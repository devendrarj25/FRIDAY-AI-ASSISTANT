/**
 * scripts/setup-windows.ps1: the switches (-Candidates opt-in, -Training forces the Full kit), the run tally of the stages the script owns, the
 * training kit (step 10), the plan size handed to the closing line, and the shape the CMD chain must keep (eleven
 * stages, 7-bit ASCII, CRLF). Source-pinned: Windows PowerShell 5.1 itself runs only on the owner's PC.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const bytes = readFileSync(path.join(root, "scripts/setup-windows.ps1"));
const ps1 = bytes.toString("latin1");

/** The text of one function: from `function <name>` to the next top-level `function` or comment block. */
function fn(name: string): string {
  const start = ps1.indexOf(`function ${name}`);
  expect(start).toBeGreaterThan(-1);
  const next = ps1.indexOf("\r\nfunction ", start + 10);
  return ps1.slice(start, next < 0 ? undefined : next);
}

/** The text of one numbered stage. */
function stage(n: number): string {
  const start = ps1.indexOf(`Write-Stage ${n} '`);
  expect(start).toBeGreaterThan(-1);
  const next = ps1.indexOf(`Write-Stage ${n + 1} '`, start);
  return ps1.slice(start, next < 0 ? ps1.indexOf("} catch {", start) : next);
}

describe("the -Candidates and -Training switches", () => {
  const param = ps1.slice(0, ps1.indexOf("\r\n)\r\n"));

  it("are switches next to -ToolchainOnly", () => {
    expect(param).toContain("[switch]$ToolchainOnly");
    expect(param).toContain("[switch]$Candidates");
    expect(param).toContain("[switch]$Training");
  });

  it("set the environment variable every child process reads, and the same variable works without the switch", () => {
    expect(ps1).toContain("if ($Candidates) { $env:FRIDAY_SETUP_CANDIDATES = '1' }");
    expect(ps1).toContain("if ($Training) { $env:FRIDAY_SETUP_TRAINING = '1' }");
    expect(param).toContain("FRIDAY_SETUP_CANDIDATES=1");
    expect(param).toContain("FRIDAY_SETUP_TRAINING=1");
    // the variable alone is enough for the training sub-step: 0 turns the Full kit off, 1 forces it, unset decides by the PC
    const kit = fn("Invoke-TrainingKit");
    expect(kit).toContain(`$trainingSwitch = "$env:FRIDAY_SETUP_TRAINING".Trim()`);
    expect(kit).toContain("if ($trainingSwitch -eq '0')");
    expect(kit).toContain("elseif ($trainingSwitch -eq '1')");
  });

  it("are run through npm as `npm run setup -- -Training` (the script is started with -File, so extra arguments reach it)", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.scripts.setup).toContain("-File scripts/setup-windows.ps1");
  });
});

describe("the training kit, step 10", () => {
  const body = fn("Invoke-TrainingKit");

  it("runs by default on every PC: the script is started whatever the switch says, never gated on it being 1", () => {
    expect(body).not.toContain(`-ne '1'`);
    expect(body).not.toContain("Get-TrainingKitBytes");
    expect(ps1).not.toContain("Get-TrainingKitBytes");
    // the decision (Lite kit everywhere, Full kit on a PC that can train, 0 off, 1 forced) is the script's own
    expect(body.indexOf("& node.exe $cli")).toBeGreaterThan(body.indexOf("Write-Step"));
    // The default prints nothing about a kit that is "on" or "off": the plain step line; only the owner's switches add a note.
    expect(body).toContain('Write-Step "Building the training kit$how"');
    expect(body).not.toMatch(
      /default: the Lite kit|Full kit when this PC can train|skipped|optional/i,
    );
    expect(body).toContain("FRIDAY_SETUP_TRAINING=0: the Lite kit only");
    expect(body).toContain("forced by -Training or FRIDAY_SETUP_TRAINING=1");
  });

  it("a checkout without the script is one skipped `training-envs` row with the reason, never a notice", () => {
    const missing = body.slice(0, body.indexOf("$trainingSwitch"));
    expect(missing).toContain("Write-StageTally 'training-envs' 0 0 1 -Bytes 0 -SkipRows");
    expect(missing).toContain("Training kit|scripts\\setup-training.cjs is not in this checkout");
    expect(missing).toContain("return");
    expect(missing).not.toContain("Write-Notice");
    expect(fn("Write-StageTally")).toContain(
      "foreach ($row in $SkipRows) { $cliArgs += @('--skip', \"$row\") }",
    );
  });

  it("is step 10, the last download (after the packs for the EXE and everything the app needs), not a twelfth stage", () => {
    const ten = stage(10);
    expect(ten).toContain("Write-Stage 10 'Tuning kits'");
    expect(ten).toContain("Invoke-TrainingKit");
    expect(ten).not.toContain("Test-StageFresh");
    expect(ps1.indexOf("Test-StageFresh 'exe-packs'")).toBeLessThan(
      ps1.indexOf("Write-Stage 10 'Tuning kits'"),
    );
    for (const n of [4, 5, 6, 7, 8, 9]) expect(stage(n)).not.toContain("Invoke-TrainingKit");
    expect(ps1).not.toMatch(/Write-Stage 12\b/);
    expect(ps1).not.toContain("Write-Stage 5 'Training");
  });

  it("runs setup-training.cjs with the FRIDAY root, only when the script exists, and skips with one line otherwise", () => {
    expect(body).toContain("Join-Path $PSScriptRoot 'setup-training.cjs'");
    expect(body).toMatch(
      /if \(-not \(Test-Path -LiteralPath \$cli\)\) \{[\s\S]*?Write-Step[\s\S]*?return/,
    );
    expect(body).toContain("& node.exe $cli --root $trainingRoot");
    expect(body).toContain("Get-FridayRootPath");
  });

  it("a failure is a notice and never a stop (FRIDAY_SETUP_STRICT stays with the older steps)", () => {
    expect(body).toContain("Write-Notice 'The training environments could not be completed.'");
    expect(body).not.toContain("throw");
    expect(body).not.toContain("Stop-OrNotice");
    expect(body).toContain("Clear-Notice (Get-NoticeId 'training kit')");
  });
});

describe("the run tally written by the stages this script owns", () => {
  const helper = fn("Write-StageTally");

  it("calls the tally CLI with every count and the optional bytes, never in the build", () => {
    expect(helper).toContain(
      "'--tally', $Name, '--installed', \"$Installed\", '--kept', \"$Kept\", '--skipped', \"$Skipped\"",
    );
    expect(helper).toContain("'--bytes', \"$Bytes\"");
    expect(helper).toContain("Join-Path $PSScriptRoot 'verified-stamp.cjs'");
    expect(helper).toContain("if ($ToolchainOnly) { return }");
    expect(helper).toContain("$global:LASTEXITCODE = $saved");
  });

  it("is written by node + Electron (1), the toolchain (2) and the EXE packs (9) with the counters the script tracks", () => {
    expect(ps1).toContain(
      "Write-StageTally 'toolchain' $script:ToolsInstalled $script:ToolsKept ($script:NoticeCount - $toolchainNotices)",
    );
    expect(ps1).toContain(
      "Write-StageTally 'node-deps' $depsInstalled $depsKept ($script:NoticeCount - $depsNotices)",
    );
    expect(stage(9)).toContain("Write-StageTally 'exe-packs' 0 1 0");
    expect(stage(9)).toContain("Write-StageTally 'exe-packs' 1 0 0");
    // a failed pack stage is a FAILED tally (never a skip), so the Step 9 row reads FAILED 1
    expect(stage(9)).toContain("Write-StageTally 'exe-packs' 0 0 0 $packsBytes -Failed 1");
    expect(fn("Write-StageTally")).toContain("'--failed'");
    // the tally comes before the clean-pass stamp, so a stage with a notice still has its counts
    expect(ps1.indexOf("Write-StageTally 'toolchain'")).toBeLessThan(
      ps1.indexOf("Save-StageStamp 'toolchain' $toolchainNotices"),
    );
    expect(ps1.indexOf("Write-StageTally 'node-deps'")).toBeLessThan(
      ps1.indexOf("Save-StageStamp 'node-deps' $depsNotices"),
    );
  });

  it("a stage that throws still leaves its tally (no 'not run' for work that started)", () => {
    const failure = ps1.slice(ps1.indexOf("} catch {\r\n  $failMessage"));
    // the toolchain is step 2 now: its tally is the one a throw at step 2 writes
    expect(failure).toContain("if ($script:CurrentStage -eq 2) { Write-StageTally 'toolchain'");
    expect(failure).toContain(
      "Write-StageTally 'toolchain' $script:ToolsInstalled $script:ToolsKept 1",
    );
    expect(failure).toContain("Write-StageTally $script:StageCounts.Name");
  });

  it("stamps the run start and hands the plan size to the closing line", () => {
    expect(ps1).toContain("$env:FRIDAY_RUN_STARTED = ");
    const plan = fn("Set-PlanBytes");
    expect(plan).toContain("download.totalBytes");
    expect(plan).toContain("$env:FRIDAY_PLAN_BYTES = ");
    expect(fn("Show-PcPlan")).toContain("Set-PlanBytes");
  });

  it("reads the plan record `prefetch-models --plan --record` just wrote, and never measures the plan a second time", () => {
    const plan = fn("Set-PlanBytes");
    expect(plan).toContain("Get-FridayRootPath");
    expect(plan).toContain("runtime\\setup-plan.json");
    expect(plan).toContain("Get-Content -LiteralPath $record -Raw | ConvertFrom-Json");
    expect(plan).not.toContain("prefetch-models.cjs");
    expect(plan).not.toContain("--plan");
    expect(fn("Show-PcPlan")).toContain("--plan --record");
    // best effort: a missing record or number leaves FRIDAY_PLAN_BYTES unset, and nothing can stop the setup
    expect(plan).toContain("catch { }");
    expect(plan).not.toContain("throw");
  });

  it("passes the bytes it measured: the files it downloaded, what npm ci unpacked and what the pack stager wrote", () => {
    expect(fn("Write-DownloadDone")).toContain(
      "$script:DownloadedBytes += [long](Get-Item -LiteralPath $Target).Length",
    );
    expect(ps1).toContain("$script:DownloadedBytes = [long]0");
    expect(ps1).toContain(
      "Write-StageTally 'toolchain' $script:ToolsInstalled $script:ToolsKept ($script:NoticeCount - $toolchainNotices) ([long]$script:DownloadedBytes)",
    );
    expect(ps1).toContain(
      "Write-StageTally 'toolchain' $script:ToolsInstalled $script:ToolsKept 1 ([long]$script:DownloadedBytes)",
    );
    const deps = stage(1);
    expect(deps).toContain("$depsStarted = Get-Date");
    expect(deps).toContain("Get-GrownBytes @((Join-Path $Root 'node_modules')) $depsStarted");
    expect(deps).toContain(
      "Write-StageTally 'node-deps' $depsInstalled $depsKept ($script:NoticeCount - $depsNotices) -Unpacked $depsBytes",
    );
    // a kept node_modules wrote nothing: no walk, 0 bytes
    expect(deps).toContain("if ($depsInstalled -gt 0) {");
    const packs = stage(9);
    expect(packs).toContain("$packsStarted = Get-Date");
    expect(packs).toContain("Get-GrownBytes @((Join-Path $Root '.cache')) $packsStarted");
    expect(packs).toContain("Write-StageTally 'exe-packs' 1 0 0 $packsBytes");
    expect(packs).toContain("Write-StageTally 'exe-packs' 0 0 0 $packsBytes -Failed 1");
    // the winget installs are not measured: no byte count is invented for them
    expect(fn("Install-WingetPackage")).not.toContain("DownloadedBytes");
  });

  it("measures with the app's own folder walk, restores $LASTEXITCODE and leaves no variable behind", () => {
    const grown = fn("Get-GrownBytes");
    expect(grown).toContain("load('activity.cjs')");
    expect(grown).toContain("dirSize(d, { budgetMs: 20000, since:");
    expect(grown).toContain("if ($ToolchainOnly) { return [long]0 }");
    expect(grown).toContain("$global:LASTEXITCODE = $saved");
    expect(grown).toContain("Remove-Item Env:FRIDAY_MEASURE_DIRS, Env:FRIDAY_MEASURE_SINCE");
  });
});

describe("the candidate models (-Candidates)", () => {
  it("are fetched by their own phase right after the chat models of step 7, only when opted in, and a failure is a notice", () => {
    const six = stage(7);
    const at = six.indexOf("scripts\\setup-python.cjs --phase 'ollama-models,local-models'");
    expect(at).toBeGreaterThan(-1);
    const after = six.slice(at);
    expect(after).toContain(`if ("$env:FRIDAY_SETUP_CANDIDATES".Trim() -eq '1') {`);
    expect(after).toContain("& node.exe scripts\\prefetch-models.cjs --phase candidates");
    expect(after.indexOf("--phase candidates")).toBeGreaterThan(
      after.indexOf("The chat models could not be set up"),
    );
    expect(after).toContain("Write-Notice 'The candidate models could not all be fetched.'");
    expect(after).toContain("Clear-Notice (Get-NoticeId 'candidate models')");
    const block = after.slice(after.indexOf('if ("$env:FRIDAY_SETUP_CANDIDATES'));
    expect(block).not.toContain("throw");
    expect(block).not.toContain("Stop-OrNotice");
  });

  it("are not a phase of setup-python.cjs (that is why the step is here)", () => {
    expect(stage(7)).not.toContain("--phase local-models,candidates");
    expect(stage(7)).not.toContain("--phase candidates\r\n  if ($LASTEXITCODE -ne 0) { throw");
  });
});

describe("step 11 and the Node.js before -> after pair", () => {
  it("reports the environment once, starts no Doctor and ends with setup's own closing table", () => {
    const nine = stage(11);
    expect(nine).toContain("check-environment.cjs --summary --in-setup");
    // setup runs no Doctor: its own closing table names what failed, and `npm run doctor` fixes it
    expect(nine).not.toContain("doctor.cjs");
    expect(ps1).not.toContain("doctor.cjs");
    expect(nine.match(/check-environment\.cjs/g)).toHaveLength(1);
    expect(nine.indexOf("check-environment.cjs")).toBeLessThan(
      nine.indexOf("setup-notices.cjs --result setup"),
    );
  });

  it("names both versions of a queued background upgrade and what to do next, after SETUP PASS", () => {
    const body = fn("Start-RunningToolUpgrades");
    expect(body).toContain("$($_.from) -> $($_.to)");
    expect(body).toContain("Open a new terminal after it to use the new version");
    expect(body).toContain("says it is still open, or what it did");
    expect(body).toContain("is out (you have $($item.Installed)");
    expect(body).toContain("scripts\\update-node.cmd");
    expect(ps1.indexOf("SETUP PASS")).toBeLessThan(
      ps1.indexOf("Start-RunningToolUpgrades\r\n  Write-FollowUps"),
    );
  });

  it("the next command still says 'updated from A to B' (scripts/running-tools-upgrade.cjs)", () => {
    const upgrade = readFileSync(path.join(root, "scripts/running-tools-upgrade.cjs"), "utf8");
    expect(upgrade).toContain("was updated from ${from} to ${now} after the last setup");
  });
});

describe("the shape the CMD chain keeps", () => {
  it("is 7-bit ASCII with CRLF line ends and no bare LF", () => {
    expect([...bytes].every((b) => b < 0x80)).toBe(true);
    expect(ps1.includes("\r\n")).toBe(true);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });

  it("has eleven stages, numbered 1 to 11, and prints `Step N of 11` from one total", () => {
    expect(ps1).toContain("$script:StageTotal = 11");
    expect(ps1).toContain("[FRIDAY] Step {0} of {1} ");
    const numbers = [...ps1.matchAll(/^ {2}Write-Stage (\d+) '/gm)].map((m) => Number(m[1]));
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("keeps the SETUP PASS closing line", () => {
    expect(ps1).toContain("[FRIDAY] SETUP PASS - FRIDAY is ready to test, build and run.");
  });
});

describe("step 2 says why the latest-release check is off", () => {
  const reasons = fn("Get-UpdateOffReason");

  it("names the one reason that applies, not a list of four", () => {
    for (const text of [
      "'CI'",
      "'offline (FRIDAY_OFFLINE=1)'",
      "'switched off (FRIDAY_SETUP_UPDATE=0)'",
      "'asked less than a day ago'",
    ])
      expect(reasons).toContain(text);
    expect(ps1).not.toContain("off (done today, FRIDAY_SETUP_UPDATE=0, CI or offline)");
    expect(stage(2)).toMatch(/latest-release check: off \(\$\(Get-UpdateOffReason\)\)/);
  });

  it("the line when the check is on is honest per item: each tool's own source, never one daily check for all", () => {
    // Two Write-Step lines, in this order (each sentence stays within 76 columns).
    expect(stage(2)).toContain(
      "Write-Step 'latest-release check: on, per tool (its official source)'\r\n    Write-Step 'a recent answer of the same source is reused'",
    );
    expect(stage(2)).toContain(
      "Write-Step 'FRIDAY_SETUP_UPDATE=1 asks every source now, =0 turns it off'",
    );
    expect(ps1).not.toContain("latest-release check: on, once a day");
  });

  it("Test-UpdateDue is the same decision: due exactly when there is no reason", () => {
    const due = fn("Test-UpdateDue");
    expect(due).toContain("Get-UpdateOffReason");
    expect(due).toMatch(/return \(-not /);
    // the force switch and a missing stamp still ask now
    expect(reasons).toMatch(/'1' -or \$mode -eq 'force' -or \$mode -eq 'true'\) \{ return '' \}/);
  });
});
