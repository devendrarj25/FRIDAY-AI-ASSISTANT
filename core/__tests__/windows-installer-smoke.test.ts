/**
 * Pins the local installer-smoke path. GitHub sets RUNNER_TEMP. A PC does not.
 * PowerShell 7.6 Join-Path rejects a null Path, which is the pack failure
 * "Cannot bind argument to parameter 'Path' because it is null."
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(__dirname, "..", "..");
const smoke = fs.readFileSync(path.join(root, "scripts/windows-installer-smoke.ps1"), "utf8");

describe("windows installer smoke", () => {
  it("stays 7-bit ASCII so Windows PowerShell 5.1 can parse it", () => {
    const high = [
      ...fs.readFileSync(path.join(root, "scripts/windows-installer-smoke.ps1")),
    ].filter((byte) => byte > 127);
    expect(high).toEqual([]);
  });

  it("defaults the Setup EXE from the repo and never joins a null RUNNER_TEMP", () => {
    expect(smoke).toContain("Set-StrictMode -Version Latest");
    expect(smoke).toContain('[string]$Installer = ""');
    expect(smoke).toContain('[string]$Product = "FRIDAY"');
    expect(smoke).toContain('[string]$ReleaseDir = ""');
    expect(smoke).toContain("config\\friday-version.json");
    expect(smoke).toContain("FRIDAY-Setup-");
    expect(smoke).toContain("release\\FRIDAY-Setup-<public version>.exe");
    expect(smoke).toContain("$env:RUNNER_TEMP");
    expect(smoke).toContain("[IO.Path]::GetTempPath()");
    expect(smoke).not.toContain("Join-Path $env:RUNNER_TEMP");
    expect(smoke).toContain("installer smoke found no Setup EXE. Expected");
    expect(smoke).toContain("installer smoke has no temp directory");
    expect(smoke).toContain('ArgumentList @("/S"');
    expect(smoke).toContain("Remove-Item -LiteralPath $sandbox");
    expect(smoke).toContain("[FRIDAY] FAIL installer smoke:");
    expect(smoke).toContain(
      "[FRIDAY] PASS installer -> boot -> reinstall -> silent update -> boot -> uninstall; data preserved",
    );
    expect(smoke).toContain("--friday-boot-selftest");
    expect(smoke).toContain("--friday-workspace=$rootDir");
    expect(smoke).toContain("$env:FRIDAY_WORKSPACE_ROOT = $rootDir");
    expect(smoke).toContain("(main.log missing at $mainLog)");
    expect(smoke).toContain("logs\\boot-selftest.txt");
    expect(smoke).toContain("(boot-selftest.txt missing at $markerPath)");
    expect(smoke).toContain("Remove-Item -LiteralPath $markerPath -Force");
    const passAt = smoke.indexOf("[FRIDAY] PASS installer");
    const failExit = smoke.indexOf("if ($null -ne $smokeError) { exit 1 }");
    expect(passAt).toBeGreaterThan(-1);
    expect(failExit).toBeGreaterThan(passAt);
  });

  it("runs the silent in-place update FRIDAY itself uses, over an install, again while the app runs, and over the published release", () => {
    // Same switches as electron/update-safety.cjs installerLaunch.
    const safety = fs.readFileSync(path.join(root, "electron/update-safety.cjs"), "utf8");
    expect(safety).toContain('["/S", "--updated", "--force-run"]');
    const switches = '"/S", "--updated", "--force-run"';
    const all = [
      ...smoke.matchAll(new RegExp(switches.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")),
    ];
    // previous release -> this build, the update over a reinstall, and the update while FRIDAY runs
    expect(all.length).toBeGreaterThanOrEqual(3);
    const repair = smoke.indexOf("In-place repair");
    const afterRepair = smoke.slice(repair, smoke.indexOf("$uninstallHits = 0"));
    expect(afterRepair).toContain(switches);
    expect(afterRepair).toContain("silent update while FRIDAY is running");
    // Data and program survive; the app is closed again; the result still boots.
    expect(afterRepair).toContain("The silent update removed the FRIDAY data folder.");
    expect(afterRepair).toContain("The silent update left no FRIDAY.exe");
    expect(afterRepair).toContain("Assert-DataIntact");
    expect(afterRepair).toContain("Stop-InstalledApp");
    expect(afterRepair).toContain("Verify-Boot");
  });

  it("updates FROM the previously published installer and checks a file in every data folder", () => {
    expect(smoke).toContain("$env:FRIDAY_PREVIOUS_INSTALLER");
    expect(smoke).toContain("Updating the previously published FRIDAY");
    // The earlier release failing to install is not this build's fault; updating it is.
    expect(smoke).toContain("the update test is skipped");
    expect(smoke).toContain("update from the previously published release");
    for (const folder of [
      "memory\\permanent",
      "conversations\\history",
      "brain-data\\knowledge",
      "database",
      "models\\local",
      "voices",
      "downloads",
      "workflows\\saved",
      "agents\\custom",
      "skills\\custom",
      "plugins\\installed",
      "modules\\custom",
    ]) {
      expect(smoke, folder).toContain(`"${folder}"`);
    }
    for (const when of [
      "The first install",
      "Reinstall / repair",
      "The silent update",
      "The keep-uninstall",
    ]) {
      expect(smoke, when).toContain(`Assert-DataIntact "${when}`);
    }
  });

  it("writes every outcome of the update test to the job summary, so a skip is never silent", () => {
    expect(smoke).toContain("function Write-Summary");
    expect(smoke).toContain("GITHUB_STEP_SUMMARY");
    for (const outcome of [
      "Update test: PASSED",
      "Update test: SKIPPED, the previously published installer did not install",
      "Update test: SKIPPED, no earlier FRIDAY was installed",
      "Update test: SKIPPED, no previously published installer was provided",
    ]) {
      expect(smoke, outcome).toContain(outcome);
    }
    expect(smoke).toContain("::warning title=Update test::");
  });

  it("is fed the published installer by the update job of PR Validation, which also fetches it", () => {
    const pr = fs.readFileSync(path.join(root, ".github/workflows/pr-validation.yml"), "utf8");
    const job = pr.slice(pr.indexOf("\n  update-windows:\n"), pr.indexOf("\n  validate:\n"));
    expect(job).toContain(
      "gh release download --repo '${{ github.repository }}' --pattern 'FRIDAY-Setup-*.exe'",
    );
    expect(job).toContain("FRIDAY_PREVIOUS_INSTALLER: ${{ steps.previous.outputs.path }}");
    expect(job).toContain("FRIDAY_SMOKE_SCENARIO: update");
    // The lifecycle job never runs the update scenario, and the update job never the lifecycle.
    expect(pr).toContain("FRIDAY_SMOKE_SCENARIO: lifecycle");
    expect(smoke).toContain('if ($scenario -eq "lifecycle")');
    expect(smoke).toContain('if ($scenario -eq "update")');
    expect(smoke).toContain("FRIDAY_SMOKE_SCENARIO must be all, lifecycle, update or erase");
  });

  it("splits the lifecycle so the two jobs take about the same time", () => {
    // The erase-all uninstall runs after the update test, not in the lifecycle job.
    expect(smoke).toContain("function Invoke-EraseAll");
    expect(smoke).toContain("erase-all uninstall: runs in the update job (scenario lifecycle)");
    const update = smoke.slice(smoke.indexOf('if ($scenario -eq "update") {'));
    expect(update.indexOf("PASS update scenario")).toBeGreaterThan(-1);
    expect(update.indexOf("Invoke-EraseAll")).toBeGreaterThan(
      update.indexOf("PASS update scenario"),
    );
  });

  it("also covers the hand-run update: previous release again, the new Setup with plain /S /D, sentinel bytes and version, then erase-all", () => {
    const update = smoke.slice(smoke.indexOf('if ($scenario -eq "update") {'));
    const keepUninstall = update.indexOf("PASS update scenario: previous release");
    const handRun = update.indexOf("PASS hand-run update");
    const eraseAll = update.indexOf("Invoke-EraseAll");
    expect(keepUninstall).toBeGreaterThan(-1);
    // After the update and the keep-uninstall, before the erase-all uninstall.
    expect(handRun).toBeGreaterThan(keepUninstall);
    expect(eraseAll).toBeGreaterThan(handRun);
    const block = update.slice(keepUninstall, handRun);
    // The previous published release goes in again, then the NEW Setup runs as a person would run it.
    expect(block).toContain(
      'Start-Tracked -FilePath $previousPath -ArgumentList @("/S", "/D=$rootDir")',
    );
    expect(block).toContain(
      'Start-Tracked -FilePath $installerPath -ArgumentList @("/S", "/D=$rootDir")',
    );
    expect(block).toContain("FRIDAY Setup (hand-run update, no --updated)");
    expect(block.indexOf("$previousPath")).toBeLessThan(block.indexOf("$installerPath"));
    // The hand-run line carries none of the update switches.
    const handLine = block
      .split("\n")
      .find((line) => line.includes("Start-Tracked -FilePath $installerPath"));
    expect(handLine).toBeDefined();
    expect(handLine).not.toContain("--updated");
    expect(handLine).not.toContain("--force-run");
    // The sentinel is compared byte for byte, and the installed version is read and checked.
    expect(smoke).toContain("function Assert-SentinelBytes");
    expect(smoke).toContain("[IO.File]::ReadAllBytes($sentinel)");
    expect(smoke).toContain("function Get-InstalledVersion");
    expect(smoke).toContain("VersionInfo");
    expect(block).toContain('Assert-SentinelBytes "The hand-run update"');
    expect(block).toContain('Assert-DataIntact "The hand-run update"');
    expect(block).toContain("Get-InstalledVersion");
    expect(block).toContain("The hand-run update installed version");
    expect(block).toContain("Verify-Boot");
    expect(block).toContain("Assert-NoInstallOrphans");
    expect(update.slice(handRun, eraseAll)).toContain("Update test (hand-run): PASSED");
    // The earlier steps stay: the update with the update switches, then the keep-uninstall.
    const updated = smoke.indexOf("FRIDAY Setup (update from the previously published release)");
    expect(updated).toBeGreaterThan(-1);
    expect(updated).toBeLessThan(smoke.indexOf("PASS update scenario: previous release"));
  });

  it("keeps the smoke file 7-bit ASCII with CRLF line ends and the hand-run step only in the update scenario", () => {
    const bytes = fs.readFileSync(path.join(root, "scripts/windows-installer-smoke.ps1"));
    expect([...bytes].filter((byte) => byte > 127)).toEqual([]);
    const text = bytes.toString("latin1");
    const lf = (text.match(/\n/g) ?? []).length;
    const crlf = (text.match(/\r\n/g) ?? []).length;
    expect(lf).toBeGreaterThan(700);
    expect(crlf).toBe(lf);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    // The hand-run block sits inside the update scenario's branch, never in the lifecycle path.
    const handRun = smoke.indexOf("PASS hand-run update");
    expect(handRun).toBeGreaterThan(smoke.indexOf('if ($scenario -eq "update") {'));
    expect(handRun).toBeLessThan(smoke.indexOf("$uninstaller = Run-Setup\r\n  Verify-Boot"));
    // The TEST build still ignores /DELETEDATA, and the refusal notes and timeouts are unchanged.
    expect(smoke).toContain("FRIDAY Test uninstall (/DELETEDATA must be ignored)");
    expect(smoke).toContain("Wait-Exit $p 900");
    expect(smoke).toContain("Wait-Exit $p 300");
    expect([...smoke.matchAll(/Show-SetupNotes \$Label/g)]).toHaveLength(3);
    expect(smoke).toContain('if (@("all", "lifecycle", "update", "erase") -notcontains $scenario)');
  });

  it("keeps the CI parameters the pipeline already passes", () => {
    const pipeline = fs.readFileSync(path.join(root, "scripts/build-pipeline.cjs"), "utf8");
    expect(pipeline).toContain('"-Installer"');
    expect(pipeline).toContain('"-Product"');
    expect(pipeline).toContain('"-ReleaseDir"');
    expect(pipeline).toContain("windows-installer-smoke.ps1");
  });

  it("prints Setup's own refusal notes whenever a Setup or uninstall run fails or hangs", () => {
    const show = smoke.indexOf("function Show-SetupNotes");
    expect(show).toBeGreaterThan(-1);
    expect(smoke.slice(show, smoke.indexOf("function Wait-Exit"))).toContain(
      '"friday-setup-refusal.txt"',
    );
    const wait = smoke.slice(
      smoke.indexOf("function Wait-Exit"),
      smoke.indexOf("# The registered uninstaller"),
    );
    const throws = [...wait.matchAll(/^\s*throw /gm)].map((m) => m.index ?? 0);
    expect(throws).toHaveLength(3);
    // Each of the three failures (timeout, lost exit code, non-zero exit code) prints the notes first.
    let previous = 0;
    for (const at of throws) {
      expect(wait.slice(previous, at)).toContain("Show-SetupNotes $Label");
      previous = at + 1;
    }
    expect([...wait.matchAll(/Show-SetupNotes \$Label/g)]).toHaveLength(3);
    // The installer writes the same file name.
    const nsh = fs.readFileSync(path.join(root, "installer/build/installer.nsh"), "utf8");
    expect(nsh).toContain('FileOpen $R0 "$TEMP\\friday-setup-refusal.txt" a');
  });

  const pwsh = (() => {
    const prefix = process.env["FRIDAY_PWSH_PREFIX"] ?? "/tmp/pwsh-prefix";
    if (!fs.existsSync(prefix)) return null;
    for (const version of fs.readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (process.platform !== "win32" && fs.existsSync(exe)) return exe;
    }
    return null;
  })();
  it.runIf(pwsh)(
    "Show-SetupNotes prints every line of the file in %TEMP% (PowerShell 7 here)",
    () => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-notes-"));
      fs.writeFileSync(
        path.join(temp, "friday-setup-refusal.txt"),
        "FRIDAY 1.2.5.7 root-validation: whole drive: D:\\\r\nFRIDAY 1.2.5.7 old-uninstaller: code 5\r\n",
      );
      const start = smoke.indexOf("function Show-SetupNotes");
      const body = smoke.slice(start, smoke.indexOf("function Wait-Exit"));
      const result = spawnSync(
        pwsh!,
        ["-NoProfile", "-NonInteractive", "-Command", `${body}\nShow-SetupNotes 'FRIDAY Setup'`],
        {
          encoding: "utf8",
          env: { ...process.env, TEMP: temp },
          timeout: 60_000,
        },
      );
      fs.rmSync(temp, { recursive: true, force: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("[FRIDAY]   FRIDAY 1.2.5.7 root-validation: whole drive");
      expect(result.stdout).toContain("[FRIDAY]   FRIDAY 1.2.5.7 old-uninstaller: code 5");
    },
  );
});

describe("windows installer smoke: Delete all after an update over a release with no ownership marks", () => {
  const nsh = fs.readFileSync(path.join(root, "installer/build/installer.nsh"), "utf8");
  const lines = smoke.replace(/\r\n/g, "\n");
  const erase = lines.slice(
    lines.indexOf("function Invoke-EraseAll"),
    lines.indexOf("function Get-Note"),
  );
  const update = lines.slice(lines.indexOf('if ($scenario -eq "update") {'));

  it("puts a file that is not FRIDAY's in the root before the update, and keeps it a data sentinel through every step", () => {
    const foreign = lines.indexOf(
      '$script:foreignFile = Join-Path $rootDir "downloads\\notes.txt"',
    );
    expect(foreign).toBeGreaterThan(-1);
    expect(foreign).toBeLessThan(
      lines.indexOf("FRIDAY Setup (update from the previously published release)"),
    );
    expect(lines.indexOf("Install the previous release")).toBe(-1);
    expect(lines).toContain(
      "$script:dataSentinels += [pscustomobject]@{ Path = $script:foreignFile; Text = $script:foreignText }",
    );
    // It sits inside a data folder FRIDAY's own list never names: a top-level stranger would turn the grant off.
    expect(lines).not.toMatch(/Join-Path \$rootDir "notes\.txt"/);
  });

  it("prints OwnedRoot, AdoptedRoot and AdoptedPreexisting, and what the root holds, before and after the update", () => {
    expect(lines).toContain("function Get-RootMarks");
    expect(lines).toContain("function Write-RootMarks");
    expect(lines).toContain(
      "OwnedRoot='$($marks.OwnedRoot)' AdoptedRoot='$($marks.AdoptedRoot)' AdoptedPreexisting='$($marks.AdoptedPreexisting)'",
    );
    const before = lines.indexOf('Write-RootMarks "with the previous release installed"');
    const run = lines.indexOf("FRIDAY Setup (update from the previously published release)");
    const after = lines.indexOf('Write-RootMarks "after the update from the previous release');
    expect(before).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(run);
    expect(lines.indexOf("Verify-Boot", after)).toBeGreaterThan(after);
  });

  it("reads the previous release as legacy only when it left neither OwnedRoot nor AdoptedRoot", () => {
    expect(lines).toContain(
      '$script:legacyUpgrade = (($marksBefore.OwnedRoot -eq "") -and ($marksBefore.AdoptedRoot -eq ""))',
    );
  });

  it("a legacy root must come out adopted with nothing pre-existing, and never owned", () => {
    expect(erase).toContain("if ($script:legacyUpgrade) {");
    expect(erase).toContain("a legacy root must be adopted, never owned");
    expect(erase).toContain('$marks.AdoptedPreexisting -ne ","');
    expect(erase).toContain("did not record the data folders as FRIDAY's");
    // The root is found by its data sentinel: the registry spells it long, RUNNER_TEMP spells it short.
    expect(erase.indexOf("function Test-IsSmokeRoot")).toBe(-1);
    expect(lines).toContain('Join-Path $Path "config\\installer-smoke-sentinel.txt"');
  });

  it("each scenario names its expected mark before the erase, so a swapped mark fails", () => {
    const legacy = erase.indexOf("if ($script:legacyUpgrade) {");
    const fresh = erase.indexOf("} else {", legacy);
    const uninstall = erase.indexOf('"FRIDAY uninstall (erase all data)"');
    expect(legacy).toBeGreaterThan(-1);
    expect(fresh).toBeGreaterThan(legacy);
    const freshBlock = erase.slice(fresh, uninstall);
    expect(freshBlock).toContain("if (-not $wholeRoot) {");
    expect(freshBlock).toContain("did not write OwnedRoot for the sandbox root");
    expect(freshBlock).toContain('if ($marks.AdoptedRoot -ne "") {');
    expect(freshBlock).toContain("a root Setup created is owned, never adopted");
    expect(uninstall).toBeGreaterThan(fresh);
    // The old fallback accepted either mark from the read-back; it must not return.
    expect(erase).not.toContain("Setup wrote no ownership mark for the sandbox root");
  });

  it("a root that held data when Setup first looked is expected adopted, never owned (the scenario all of the release)", () => {
    // The data goes into the root before the first Setup in every scenario but erase, and the script says so once.
    expect(lines).toContain("$script:rootHeldDataAtSetup = $false");
    expect(lines).toMatch(
      /if \(\$scenario -ne "erase"\) \{\s+New-DataSentinels\s+\$script:rootHeldDataAtSetup = \$true/,
    );
    const legacy = erase.indexOf("if ($script:legacyUpgrade) {");
    const held = erase.indexOf("} elseif ($script:rootHeldDataAtSetup) {", legacy);
    const fresh = erase.indexOf("} else {", held);
    expect(held).toBeGreaterThan(legacy);
    expect(fresh).toBeGreaterThan(held);
    const heldBlock = erase.slice(held, fresh);
    expect(heldBlock).toContain("if ($wholeRoot) {");
    expect(heldBlock).toContain("must be adopted, never owned");
    expect(heldBlock).toContain("if (-not $adoptedRoot) {");
    expect(heldBlock).toContain("was not recorded as adopted");
    // A root Setup created (erase) is still asserted OWNED in the branch after it.
    expect(erase.slice(fresh)).toContain("did not write OwnedRoot for the sandbox root");
    // The marks are printed after the first install and after the keep-uninstall, so a hosted log explains itself.
    expect(lines).toContain('Write-RootMarks "after the first install"');
    expect(lines).toContain('Write-RootMarks "after the keep-uninstall"');
  });

  it("the adopted contract: program gone, FRIDAY's data folders gone, the folder and every other file stay", () => {
    expect(erase).toContain("The ADOPTED contract");
    expect(erase).toContain("left the program folder behind");
    expect(erase).toContain("Assert-NoInstallOrphans");
    expect(erase).toContain("kept FRIDAY's own data folder");
    expect(erase).toContain("removed '$top'");
    expect(erase).toContain("removed a file that is not FRIDAY's");
    expect(erase).toContain("removed the folder itself");
    // The eight folders it may erase are the eight the uninstaller removes.
    const shipped = [...nsh.matchAll(/!insertmacro FridayUnOwnFolder "([^"]+)"/g)].map((m) => m[1]);
    const listed = /\$erasable = @\(([^)]*)\)/.exec(erase)?.[1] ?? "";
    expect([...listed.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort()).toEqual([...shipped].sort());
    // The adoption list comes from the registry, so a folder an earlier owner had keeps being asserted as kept.
    expect(erase).toContain("$before.IndexOf");
    expect(erase).toContain("AdoptedPreexisting");
  });

  it("an owned root (a fresh install) still must disappear whole, with the same messages as before", () => {
    expect(erase).toContain("if (-not $wholeRoot) {");
    expect(erase).toContain("Erase-all uninstall left the FRIDAY folder behind: $rootDir");
    expect(erase).toContain("Erase-all uninstall left the data sentinel behind.");
    expect(erase).toContain(
      "[FRIDAY] PASS erase-all uninstall removed the program, the data folder and the per-user traces",
    );
    expect(erase.indexOf("if (-not $wholeRoot) {")).toBeLessThan(
      erase.indexOf("Erase-all uninstall left the FRIDAY folder behind: $rootDir"),
    );
    // FRIDAY Test still ignores /DELETEDATA, ahead of any of this.
    expect(erase.indexOf("FRIDAY Test uninstall (/DELETEDATA must be ignored)")).toBeLessThan(
      erase.indexOf('$marks = Write-RootMarks "before the erase-all uninstall"'),
    );
  });

  it("parses with the PowerShell parser where pwsh exists", () => {
    const pwsh = ["/tmp/pwsh-prefix/7.5.4/pwsh", "pwsh"].find((exe) => {
      try {
        return spawnSync(exe, ["-NoProfile", "-Command", "1"], { timeout: 20_000 }).status === 0;
      } catch {
        return false;
      }
    });
    if (!pwsh) return;
    const file = path.join(root, "scripts/windows-installer-smoke.ps1");
    const result = spawnSync(
      pwsh,
      [
        "-NoProfile",
        "-Command",
        `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file}',[ref]$t,[ref]$e);$e.Count`,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(result.stdout.trim()).toBe("0");
  });
});

describe("windows installer smoke: every failure names its check in one ::error line", () => {
  const CHECKS = ["install", "boot", "reinstall", "update", "uninstall", "erase"];
  const lines = smoke.split(/\r?\n/);

  it("defines one writer that prints '::error title=Installer smoke::<check>: <reason>' on one line", () => {
    const at = smoke.indexOf("function Write-SmokeError");
    expect(at).toBeGreaterThan(-1);
    const body = smoke.slice(at, smoke.indexOf("\n}", at));
    expect(body).toContain("::error title=Installer smoke::");
    expect(body).toMatch(/Write-Host "::error title=Installer smoke::\$\{Check\}: \$Reason"/);
    // a newline, a carriage return or a percent sign in the reason must never start a second workflow command
    expect(body).toMatch(/-replace/);
    expect([...body.matchAll(/Write-Host "::error/g)]).toHaveLength(1);
  });

  it("every non-zero exit is directly preceded by the ::error writer", () => {
    const exits = lines
      .map((line, index) => ({ line: line.trim(), index }))
      .filter(({ line }) => /\bexit\s+[1-9]/.test(line) && !line.startsWith("#"));
    expect(exits.length).toBeGreaterThanOrEqual(2);
    for (const { line, index } of exits) {
      const window = lines.slice(Math.max(0, index - 2), index + 1).join("\n");
      expect(window, line).toMatch(/Write-SmokeError/);
    }
    // the scenario check sits outside the try, so it reports and exits instead of throwing
    const check = smoke.indexOf("-notcontains $scenario");
    expect(smoke.slice(check, check + 300)).not.toContain("throw");
  });

  it("reports the stage that was running: install, boot, reinstall, update, uninstall, erase", () => {
    for (const check of CHECKS) {
      expect(smoke, check).toContain(`$script:smokeStage = "${check}"`);
    }
    expect(smoke).toContain("Write-SmokeError $script:smokeStage $smokeError");
    expect(smoke).toContain('$script:smokeStage = "install"');
    // Verify-Boot owns the boot stage, Invoke-EraseAll the erase stage
    const boot = smoke.slice(smoke.indexOf("function Verify-Boot"));
    expect(boot.slice(0, 120)).toContain('$script:smokeStage = "boot"');
    const erase = smoke.slice(smoke.indexOf("function Invoke-EraseAll"));
    expect(erase.slice(0, 120)).toContain('$script:smokeStage = "erase"');
  });

  it("keeps the old failure line and the single exit the pipeline reads", () => {
    expect(smoke).toContain("[FRIDAY] FAIL installer smoke:");
    expect(smoke).toContain("if ($null -ne $smokeError) { exit 1 }");
    expect(smoke).toContain("FRIDAY_SMOKE_SCENARIO must be all, lifecycle, update or erase");
  });

  it("prints the ::error line when pwsh runs the script with a bad scenario", () => {
    const pwsh = ["/tmp/pwsh-prefix/7.5.4/pwsh", "pwsh"].find((exe) => {
      try {
        return spawnSync(exe, ["-NoProfile", "-Command", "1"], { timeout: 20_000 }).status === 0;
      } catch {
        return false;
      }
    });
    if (!pwsh) return;
    const result = spawnSync(
      pwsh,
      ["-NoProfile", "-File", path.join(root, "scripts/windows-installer-smoke.ps1")],
      {
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, FRIDAY_SMOKE_SCENARIO: "nonsense" },
      },
    );
    expect(result.status).not.toBe(0);
    const errors = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("::error"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^::error title=Installer smoke::install: FRIDAY_SMOKE_SCENARIO/);
  });
});

describe("the processes of the tested install", () => {
  const script = fs
    .readFileSync(path.join(root, "scripts/windows-installer-smoke.ps1"), "utf8")
    .replace(/\r\n/g, "\n");
  const body = (name: string) =>
    script.slice(script.indexOf(`function ${name}`)).split("\n}\n")[0]!;

  it("are ended in one call with the parent first, and whatever survives still fails the test", () => {
    const stop = body("Stop-OwnedProcesses");
    expect(stop.match(/taskkill\.exe/g)).toHaveLength(1);
    expect(stop).toContain("$first + $ids | Select-Object -Unique");
    expect(stop.trimEnd().endsWith("Get-OwnedProcesses")).toBe(true);
    const check = body("Assert-NoInstallOrphans");
    expect(check).toContain("$left = @(Stop-OwnedProcesses 30)");
    expect(check).toMatch(/if \(\$left\.Count -gt 0\) \{[\s\S]*throw "Orphan is still running/);
  });
});
