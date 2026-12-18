/**
 * The eleven stages of `npm run setup` in the owner's order (scripts/setup-windows.ps1), by category and dependency: Node +
 * Electron, the toolchain, the agent tools, the Python packages and runtimes, the GPU libraries, the model runners, the chat
 * models, the voice packs and models, the packs for the EXE (no FRIDAY weights are assembled), the tuning kits (the last
 * download), and one final check that downloads nothing. Each stage runs ONE phase (or one csv of phases) of
 * scripts/setup-python.cjs (`--phase <csv>`), so no block is run (or printed) twice, and the plan is printed once.
 * Source pins, plus a real PowerShell 7 parse and closing-row run where `pwsh` exists (a visible skip elsewhere).
 * Linux evidence only: the Windows run is the owner's.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const bytes = readFileSync(path.join(root, "scripts/setup-windows.ps1"));
const ps1 = bytes.toString("latin1");

/** The text of one top-level function (it ends at a `}` in the first column). */
const fn = (name: string) =>
  ps1.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

/** The text of one numbered stage: from its Write-Stage call to the next one (or the closing catch). */
function stage(n: number): string {
  const start = ps1.indexOf(`Write-Stage ${n} '`);
  expect(start, `Write-Stage ${n}`).toBeGreaterThan(-1);
  const next = ps1.indexOf(`Write-Stage ${n + 1} '`, start);
  const end = next > -1 ? next : ps1.indexOf("} catch {", start);
  return ps1.slice(start, end);
}

/** The titles `Step N of 11` prints, in order (the same words as STAGES in scripts/setup-notices.cjs). */
const NAMES = [
  "Node + Electron",
  "Toolchain",
  "Agent tools",
  "Python packages and runtimes",
  "GPU libraries",
  "Model runners",
  "Chat models (fast + best)",
  "Voice packs and models",
  "Packs for the EXE",
  "Tuning kits",
  "Final check (no downloads)",
];

describe("setup-windows.ps1 keeps its shape", () => {
  it("is 7-bit ASCII with CRLF line ends only", () => {
    expect([...bytes].every((b) => b < 128)).toBe(true);
    const lf = (ps1.match(/\n/g) || []).length;
    expect((ps1.match(/\r\n/g) || []).length).toBe(lf);
    expect(lf).toBeGreaterThan(1000);
  });
});

describe("the eleven stages, in the owner's order", () => {
  it("names the eleven stages with single-quoted names, one total of eleven, and the counter reaches 11", () => {
    expect(ps1.match(/\$script:StageTotal = 11/g)).toHaveLength(1);
    expect(ps1).not.toMatch(/StageTotal = 9/);
    const calls = [...ps1.matchAll(/^\s*Write-Stage (\d+) '([^']+)'\r?$/gm)].map((m) => [
      Number(m[1]),
      m[2],
    ]);
    expect(calls).toEqual(NAMES.map((name, i) => [i + 1, name]));
    expect(calls.at(-1)?.[0]).toBe(11);
    expect(fn("Write-Stage")).toContain("Step {0} of {1}");
  });

  it("sets FRIDAY_STEP for every stage and takes it away at the end, so a Ctrl+C names the step to continue at", () => {
    expect(fn("Write-Stage")).toContain('$env:FRIDAY_STEP = "$Number"');
    expect(ps1).toContain("Remove-Item Env:FRIDAY_STEP");
    expect(ps1).toContain(
      "Ctrl+C: stopped safely, run npm run setup again, it continues at step {0}",
    );
    expect(ps1).toMatch(/\$global:LASTEXITCODE -eq 130/);
  });

  it("makes Node.js and npm ready right after the PC check and before the plan, not inside the toolchain step", () => {
    const init = fn("Initialize-NodeRuntime");
    expect(init).toContain("Ensure-Tool 'Node.js' 'node.exe'");
    expect(init).toContain("Ensure-Tool 'npm' 'npm.cmd'");
    expect(stage(2)).not.toContain("Ensure-Tool 'Node.js'");
    expect(stage(2)).not.toContain("Ensure-Tool 'npm'");
    const check = ps1.indexOf("\r\n  Test-PcPreflight\r\n");
    const node = ps1.indexOf("\r\n  Initialize-NodeRuntime\r\n");
    const plan = ps1.indexOf("\r\n  Show-PcPlan\r\n");
    expect(check).toBeGreaterThan(-1);
    expect(node).toBeGreaterThan(check);
    expect(plan).toBeGreaterThan(node);
    expect(plan).toBeLessThan(ps1.indexOf("Write-Stage 1 '"));
  });

  it("step 1: Node + Electron: the dependency install with the npm-ci limit and the registry chain, then Electron", () => {
    const body = stage(1);
    expect(body).toContain("scripts\\node-modules-current.cjs");
    expect(body).toContain("--limit npm-ci");
    expect(body).toContain("https://registry.npmjs.org/");
    expect(body).toContain("https://registry.npmmirror.com/");
    expect(body).toContain("scripts\\ensure-electron.cjs");
    expect(body.indexOf("npm.cmd ci")).toBeLessThan(body.indexOf("ensure-electron.cjs"));
    // The build runs the toolchain alone (-ToolchainOnly): it never installs the dependencies.
    expect(body).toContain("if (-not $ToolchainOnly) {");
  });

  it("puts the agent tools (no Python needed) before the Python environment", () => {
    expect(stage(3)).toContain("scripts\\prefetch-toolkit.cjs");
    expect(stage(3)).toContain("Get-NoticeId 'agent toolkit'");
    expect(ps1.indexOf("scripts\\prefetch-toolkit.cjs")).toBeLessThan(
      ps1.indexOf("scripts\\setup-python.cjs"),
    );
  });

  it("step 4: the runtimes phase (Python, packages, voice runtimes), then the runtime folders; no GPU libraries and no tuning kit here", () => {
    const body = stage(4);
    expect(body).toContain("scripts\\setup-python.cjs --phase runtimes");
    expect(body.indexOf("--phase runtimes")).toBeLessThan(
      body.indexOf("scripts\\init-runtime.cjs"),
    );
    expect(body).not.toMatch(/--phase (gpu-libs|engines|ollama-models|local-models|voice|weights)/);
    expect(body).not.toContain("Invoke-TrainingKit");
  });

  it("step 5: the GPU libraries are their own phase, after the Python packages and before every runner and model", () => {
    const body = stage(5);
    expect(body).toContain("scripts\\prefetch-models.cjs --plan --delta --scope gpu");
    expect(body).toContain("scripts\\setup-python.cjs --phase gpu-libs\r\n");
    expect(body).not.toMatch(/--phase (runtimes|engines|ollama-models|local-models|voice)/);
    expect(body).toContain("'runtime:gpu-libs'");
  });

  it("step 9: only the packs for the EXE, after every download the app needs to run; setup assembles no FRIDAY weights", () => {
    const body = stage(9);
    expect(body).toContain("scripts\\stage-toolchain.cjs");
    expect(body).not.toMatch(/--phase|setup-python\.cjs|[Ww]eights|FRIDAY Core/);
    expect(ps1).not.toContain("--phase weights");
    expect(ps1).toMatch(
      /\(Get-NoticeId 'packs'\) 'Packs for the EXE' '' 9 \} else \{ Clear-Notice/,
    );
  });

  it("step 10: the tuning kits are the last download, after the packs for the EXE", () => {
    const body = stage(10);
    expect(body).toContain("Invoke-TrainingKit");
    // the chat models that waited come after the kit, through one function (its --phase call is not in the stage body)
    expect(body).toContain("Invoke-TrainingKit\r\n  Invoke-DeferredChatPulls");
    expect(body).not.toMatch(/--phase|setup-python\.cjs|stage-toolchain/);
    expect(ps1.indexOf("Write-Stage 9 '")).toBeLessThan(ps1.indexOf("Write-Stage 10 '"));
  });

  it("step 6: the plan delta once the GPU libraries are in, then the model runners (Ollama and llama.cpp) alone", () => {
    const body = stage(6);
    expect(body).toContain("scripts\\prefetch-models.cjs --plan --delta --scope engines");
    expect(body).toContain("scripts\\setup-python.cjs --phase engines\r\n");
    expect(body).not.toContain("ollama-models");
    expect(body.indexOf("--plan --delta")).toBeLessThan(body.indexOf("--phase engines"));
  });

  it("step 7: the two chat models and the chat fallback; FRIDAY Core is not fetched, and the candidates phase runs only for the owner's override (the one writer of its tally)", () => {
    const body = stage(7);
    expect(body).toContain("scripts\\setup-python.cjs --phase 'ollama-models,local-models'");
    // A bare a,b is the PowerShell array operator: it would reach node as two arguments.
    expect(body).not.toMatch(/--phase [a-z-]+,[a-z-]/);
    expect(body).not.toMatch(/Write-Step '[^']*FRIDAY Core when/);
    // setup never names, fetches, assembles or checks FRIDAY weight packs: no --core, no weights phase, no Core line at all
    expect(ps1).not.toMatch(/prefetch-models\.cjs[^\r\n]*--core\b/);
    expect(ps1).not.toMatch(/--phase[ =][^\r\n]*\bweights\b/);
    expect(ps1).not.toMatch(/assemble-weights|FRIDAY_BUILD_PACKS/);
    expect(body).not.toMatch(/FRIDAY Core|Models page adds it/);
    // R10: the candidate models are no part of any plan. Only the owner's override (FRIDAY_SETUP_CANDIDATES=1) runs the
    // phase; without it nothing runs, prints or is counted (no else branch, no skipped row).
    expect(body.match(/prefetch-models\.cjs --phase candidates/g)).toHaveLength(1);
    expect(body).toMatch(
      /if \("\$env:FRIDAY_SETUP_CANDIDATES"\.Trim\(\) -eq '1'\) \{[\s\S]*?prefetch-models\.cjs --phase candidates/,
    );
    expect(body).not.toMatch(
      /\} else \{\r?\n\s*& node\.exe scripts\\prefetch-models\.cjs --phase candidates/,
    );
    expect(ps1).not.toMatch(/Write-StageTally 'candidates'/);
  });

  it("step 8: the voice packs first, then the voice models; the voice runtimes belong to step 4 (no tuning kit here)", () => {
    const body = stage(8);
    expect(body).toContain("scripts\\setup-python.cjs --phase voice-packs\r\n");
    expect(body).toContain("scripts\\setup-python.cjs --phase voice-models");
    expect(body.indexOf("--phase voice-packs")).toBeLessThan(body.indexOf("--phase voice-models"));
    expect(body).not.toContain("--phase voice-runtimes");
    expect(body).not.toContain("Invoke-TrainingKit");
    expect(stage(4)).not.toContain("voice-packs");
    expect(ps1).not.toContain("--phase voice-runtimes");
  });

  it("step 11 downloads nothing: no installer, no fetch, no phase; one environment report, no Doctor, then setup's own closing table", () => {
    const body = stage(11);
    // ONE report (it records its rows and prints its table once, no list), then setup's own table of what happened.
    expect(body).toContain("scripts\\check-environment.cjs --summary --in-setup");
    expect(body.match(/check-environment\.cjs/g)).toHaveLength(1);
    expect(body).toContain("scripts\\setup-notices.cjs --result setup");
    expect(body.indexOf("check-environment.cjs")).toBeLessThan(
      body.indexOf("setup-notices.cjs --result setup"),
    );
    // setup starts no Doctor, in any form
    expect(body).not.toContain("doctor.cjs");
    expect(body).not.toContain("npm.cmd run doctor");
    expect(body).not.toContain("FRIDAY_SETUP_RUN");
    expect(body).not.toContain("FRIDAY Doctor did not pass");
    expect(body).not.toContain("setup-python.cjs");
    expect(body).not.toContain("prefetch-");
    for (const download of [
      "stage-toolchain.cjs",
      "ensure-electron.cjs",
      "npm.cmd ci",
      "Install-",
      "Invoke-WebRequest",
      "Invoke-OfficialDownload",
      "winget",
      "fetch-file.cjs",
    ]) {
      expect(body, download).not.toContain(download);
    }
  });

  it("runs the phases in the order of the flow, each once, and never the whole script in one go", () => {
    const order = [
      "--phase runtimes",
      "--phase gpu-libs\r\n",
      "--plan --delta --scope engines",
      "--phase engines\r\n",
      "--phase 'ollama-models,local-models'",
      "--phase voice-packs\r\n",
      "--phase voice-models",
      "scripts\\stage-toolchain.cjs",
      "Invoke-TrainingKit\r\n  Invoke-DeferredChatPulls\r\n\r\n  Write-Stage 11",
      "scripts\\check-environment.cjs --summary --in-setup",
      "& node.exe scripts\\setup-notices.cjs --result setup\r\n",
    ].map((needle) => ps1.indexOf(needle));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const calls = [...ps1.matchAll(/& node\.exe scripts\\setup-python\.cjs([^\r\n]*)/g)].map(
      (m) => m[1],
    );
    expect(calls).toHaveLength(6);
    expect(calls.every((call) => call?.includes("--phase "))).toBe(true);
  });
});

describe("a step that makes no progress is stopped and the next source is tried", () => {
  const live = readFileSync(path.join(root, "scripts/live-console.cjs"), "utf8");

  it("runs every winget call under the winget limit and treats exit 124 as a method failure, never a hard stop", () => {
    expect(fn("Invoke-WingetQuiet")).toContain("--limit winget");
    expect(fn("Install-WingetPackage")).toMatch(/\$code -eq 124/);
    expect(fn("Install-WingetPackage")).toContain("trying the next source");
  });

  it("stops a vendor installer that runs past the vendor-installer limit of live-console.cjs, with its children", () => {
    const hard = live.match(
      /"vendor-installer": \{ idleMs: \d+_?\d*, hardMs: (\d+) \* MINUTE \}/,
    )?.[1];
    expect(hard).toBeDefined();
    expect(ps1).toContain(`$script:InstallerHardMinutes = ${hard}`);
    const wait = fn("Wait-InstallerProcess");
    expect(wait).toContain("Stop-ProcessTree $Process.Id");
    expect(wait).toContain("$script:InstallerTimedOut = $true");
    expect(wait).toContain("still running");
    expect(fn("Stop-ProcessTree")).toContain("taskkill.exe /PID $ProcessId /T /F");
    expect(fn("Install-Package")).toContain("trying the next source");
  });

  it("uses the npm-ci limit and the registry chain of the same table", () => {
    expect(live).toMatch(/"npm-ci": \{ idleMs: 90_000, hardMs: 20 \* MINUTE \}/);
    expect(stage(1)).toContain("$LASTEXITCODE -eq 124");
  });
});

describe("one plan, one list, one owner of the closing blocks", () => {
  it("does not clear FRIDAY_PLAN_PRINTED, so no later step prints the plan again", () => {
    expect(ps1).not.toContain("Remove-Item Env:FRIDAY_PLAN_PRINTED");
  });

  it("recognises the plan by its header, records it at the start and prints only the deltas from step 5 on", () => {
    const show = fn("Show-PcPlan");
    expect(show).toContain("^This PC\\b");
    expect(show).not.toContain("this PC:");
    expect(show).toContain("--plan --record");
    expect(show).toContain("$env:FRIDAY_PLAN_PRINTED = '1'");
    expect(show).toMatch(/Get-Command node\.exe/);
    // A fresh PC has no Node.js yet: Show-PcPlan is called again at step 4, and says why when it still cannot.
    expect(stage(4)).toContain("Show-PcPlan -Late");
    expect(ps1.indexOf("\r\n  Show-PcPlan\r\n")).toBeLessThan(ps1.indexOf("Write-Stage 1 '"));
  });

  it("names setup as the owner of the lists, stamps the run start and shares one list file", () => {
    const init = fn("Initialize-SetupRun");
    expect(init).toContain("if ($ToolchainOnly) { return }");
    expect(init).toContain("$env:FRIDAY_SUMMARY_OWNER = 'setup'");
    expect(init).toContain("$env:FRIDAY_RUN_STARTED");
    expect(init).toContain("$env:FRIDAY_NOTICE_LIST_FILE");
    expect(ps1).toMatch(/\r\n {2}Initialize-SetupRun\r\n/);
    expect(ps1.indexOf("Initialize-SetupRun\r\n")).toBeLessThan(
      ps1.indexOf("\r\n  Show-PcPlan\r\n"),
    );
  });

  it("announces the FRIDAY folder once: the variable is set after the first model stage", () => {
    const six = stage(6);
    expect(six).toContain("$env:FRIDAY_FOLDER_ANNOUNCED = '1'");
    expect(six.indexOf("--phase engines")).toBeLessThan(six.indexOf("FRIDAY_FOLDER_ANNOUNCED"));
  });

  it("leaves a verified stamp per stage the script owns, only when the stage was clean", () => {
    const stamp = fn("Save-StageStamp");
    expect(stamp).toContain("verified-stamp.cjs");
    expect(stamp).toContain("record");
    expect(stamp).toMatch(/NoticeCount/);
    for (const name of ["toolchain", "node-deps"]) {
      expect(ps1, name).toContain(`Save-StageStamp '${name}'`);
    }
    // The packs stage records its own stamp (with its counts) from stage-toolchain.cjs: the script never stamps it twice.
    expect(ps1).not.toContain("Save-StageStamp 'exe-packs'");
    expect(readFileSync(path.join(root, "scripts/stage-toolchain.cjs"), "utf8")).toContain(
      'record("exe-packs"',
    );
    // A fresh stamp skips the packs download; FRIDAY_FORCE=1 and --force are the CLI's own answer.
    const fresh = fn("Test-StageFresh");
    expect(fresh).toContain("verified-stamp.cjs");
    expect(fresh).toContain("fresh");
    expect(stage(9)).toContain("Test-StageFresh 'exe-packs'");
  });

  it("ends with the ONE result table and its reasons, the versions line and SETUP PASS (no Doctor table)", () => {
    const body = stage(11);
    const report = body.indexOf("scripts\\check-environment.cjs --summary --in-setup");
    const result = body.indexOf("scripts\\setup-notices.cjs --result setup");
    const versions = body.indexOf("versions - node");
    const pass = body.indexOf("SETUP PASS");
    expect(report).toBeGreaterThan(-1);
    expect(body).not.toContain("doctor.cjs");
    expect(result).toBeGreaterThan(report);
    expect(versions).toBeGreaterThan(result);
    expect(pass).toBeGreaterThan(versions);
    // The list of open items is printed by setup-notices (once); the script repeats only what it never recorded.
    expect(fn("Write-FollowUps")).toContain("Only what no notice record holds");
    expect(fn("Write-Notice")).toMatch(/Record-Notice/);
    expect(fn("Write-Notice")).toMatch(/if \(-not \$recorded\) \{ Add-FollowUp \$line \}/);
  });
});

describe("the Node.js update line says what really happens", () => {
  it("names the versions, the visible window, the one prompt, the restore and what the next command does", () => {
    const body = fn("Start-RunningToolUpgrades");
    expect(body).toContain("a Node.js update window opens when this setup has ended");
    expect(body).toContain("ONCE (choose Yes)");
    expect(body).toContain("the old copy is put back");
    expect(body).toContain("says it is still open, or what it did");
    expect(body).toContain("$($script:UpgradeLog)");
    expect(body).toContain("$($_.from) -> $($_.to)");
    expect(body).not.toContain("hidden window");
    expect(body).not.toContain("-WindowStyle Hidden");
    expect(body).not.toContain("Wait about a minute");
  });
});

describe("every download and install prints one closing row", () => {
  it("merges the SHA-256 lines into the row and has no separate verified line", () => {
    expect(ps1).not.toMatch(/Write-Step "SHA-256 (verified|matches)/);
    expect(ps1).not.toMatch(/Write-Step "publisher signature verified/);
    expect(ps1).not.toMatch(/Write-Step 'SHA-256 verified/);
    expect(ps1).not.toMatch(/Write-Step "downloaded \$\(Split-Path/);
    expect(ps1).toContain("Write-DownloadRow 'sha256'");
    expect(fn("Write-DownloadRow")).toContain("$Check ok");
    expect(ps1.match(/Write-DownloadRow '/g)?.length).toBeGreaterThanOrEqual(4);
    // a download through the pin resolver draws its one closing row too, with the check it passed
    expect(fn("Receive-DataRow")).toContain("Write-DoneRow");
    expect(fn("Receive-DataRow")).toContain("{3} ok");
  });

  it("hands a known SHA-256 to fetch-file.cjs, which prints the row with `sha256 ok`", () => {
    expect(fn("Invoke-NodeDownload")).toContain("--sha256");
    expect(fn("Invoke-OfficialDownload")).toContain("[string]$Sha256 = ''");
    expect(fn("Get-AssetSha256")).toContain("digest");
  });

  it("prints a row for an unpacked archive and for an installer that ran", () => {
    expect(fn("Write-UnpackRow")).toContain("unpacked");
    // the two archive installs of step 1 and the per-user Node.js copy of the recovery
    expect(ps1.match(/Write-UnpackRow \$file /g)).toHaveLength(3);
    expect(fn("Install-Package")).toContain("installer finished with exit code");
    expect(fn("Install-Package")).toContain("Write-DoneRow");
  });

  it("keeps winget's own lines for FRIDAY_VERBOSE=1 and prints the closing row", () => {
    const quiet = fn("Invoke-WingetQuiet");
    expect(quiet).toContain("FRIDAY_VERBOSE");
    expect(quiet).toContain("& winget @WingetArgs 2>&1");
    expect(fn("Install-WingetPackage")).toContain("Write-DoneRow");
    expect(fn("Install-WingetPackage")).toContain("winget finished for $PackageId with exit code");
  });
});

function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  if (hasCommand("pwsh")) return "pwsh";
  for (const prefix of [process.env["FRIDAY_PWSH_PREFIX"], "/tmp/pwsh-prefix"]) {
    if (!prefix || !existsSync(prefix)) continue;
    for (const version of readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
const pwsh = findPwsh();

describe.runIf(pwsh !== null && process.platform !== "win32")(
  "PowerShell 7 reads the script and runs the new helpers",
  () => {
    it("parses with no error", () => {
      const probe =
        "$e = $null; $t = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('" +
        path.join(root, "scripts", "setup-windows.ps1") +
        "', [ref]$t, [ref]$e); $e.Count";
      const out = spawnSync(pwsh!, ["-NoProfile", "-Command", probe], { encoding: "utf8" });
      expect(out.stdout.trim()).toBe("0");
    }, 30_000);

    const run = (names: string[], script: string) => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-stage-order-"));
      try {
        const file = path.join(dir, "run.ps1");
        const body = names.map((name) => fn(name).replace(/\r/g, "")).join("\n");
        writeFileSync(
          file,
          `$ErrorActionPreference = 'Stop'\n$Root = '${root}'\n$script:ToolchainOnly = $false\n$ToolchainOnly = $false\n${body}\n${script}\n`,
        );
        const out = spawnSync(pwsh!, ["-NoProfile", "-File", file], {
          encoding: "utf8",
          timeout: 60_000,
        });
        return `${out.stdout}${out.stderr}`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const rowNames = [
      "Get-LineWidth",
      "Format-Wrapped",
      "Test-LiveConsole",
      "Write-Step",
      "Format-Size",
      "Format-Elapsed",
      "Write-DoneRow",
      "Write-DownloadRow",
    ];

    it("prints one row with size, time, speed and the check, and no second row for the same file", () => {
      const out = run(
        rowNames,
        [
          "$script:PendingDownload = @{ Name = 'node-v26.msi'; Bytes = 31457280.0; Seconds = 6.0; Method = 'curl.exe'; Printed = $false; Checked = $false }",
          "Write-DownloadRow 'sha256'",
          "Write-DownloadRow 'sha256'",
          "'END'",
        ].join("\n"),
      );
      const rows = out.split("\n").filter((line) => line.includes("node-v26.msi"));
      expect(rows).toHaveLength(1);
      // 31 457 280 bytes: decimal units, one decimal (the one byte formatter), and the speed in the same units
      expect(rows[0]).toContain("31.5 MB in 6s");
      expect(rows[0]).toContain("5.2 MB/s");
      expect(rows[0]).toContain("sha256 ok");
      expect(rows[0]).toContain("via curl.exe");
    });

    it("adds only a short check line after a row that fetch-file.cjs already drew without one", () => {
      const out = run(
        rowNames,
        [
          "$script:PendingDownload = @{ Name = 'a.zip'; Bytes = 1048576.0; Seconds = 1.0; Method = 'Node.js (fetch-file.cjs)'; Printed = $true; Checked = $false }",
          "Write-DownloadRow 'sha256'",
          "$script:PendingDownload = @{ Name = 'b.zip'; Bytes = 1048576.0; Seconds = 1.0; Method = 'Node.js (fetch-file.cjs)'; Printed = $true; Checked = $true }",
          "Write-DownloadRow 'sha256'",
        ].join("\n"),
      );
      expect(out).toContain("a.zip  sha256 ok");
      expect(out).not.toContain("b.zip");
    });

    it("formats a long wait as minutes and seconds", () => {
      const out = run(["Format-Elapsed"], "Format-Elapsed 65.4\nFormat-Elapsed 7.2");
      expect(out.split("\n").filter(Boolean)).toEqual(["1m05s", "7s"]);
    });
  },
);
