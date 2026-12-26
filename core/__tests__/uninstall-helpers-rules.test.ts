/**
 * The two PowerShell helpers the uninstaller and Setup run before they remove anything: close-friday.ps1 (stop what holds
 * FRIDAY's folders) and remove-source-root-data.ps1 (remove FRIDAY's data from a source checkout, and cut every link inside
 * a folder before it is deleted as a whole). The rules are run for real in PowerShell where this machine has it, by loading
 * the helper's own functions from its parse tree, and skip visibly where it does not. Real Windows processes, elevation and
 * NSIS do not run here: that stays unverified until the owner runs Setup and the uninstaller on Windows.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const root = path.resolve(__dirname, "..", "..");
const closer = path.join(root, "installer", "build", "close-friday.ps1");
const cleaner = path.join(root, "installer", "build", "remove-source-root-data.ps1");
const closerText = readFileSync(closer, "utf8").replace(/\r\n/g, "\n");
const cleanerText = readFileSync(cleaner, "utf8").replace(/\r\n/g, "\n");

/** PowerShell 7 or Windows PowerShell, where this machine has one (FRIDAY_PWSH names a specific one). */
function findShell(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  return ["pwsh", "powershell"].find((name) => hasCommand(name)) ?? null;
}
const shell = findShell();
const linkType = process.platform === "win32" ? "junction" : "dir";

/**
 * Runs `body` after loading the named functions and top-level assignments of `script` from its parse tree, so the test
 * exercises the helper's own code without running the helper (which would read or stop real processes).
 */
function harness(
  script: string,
  functions: string[],
  assignments: string[],
  body: string,
  env: Record<string, string>,
): { status: number | null; out: string } {
  const dir = makeTemp("friday-ps-harness-");
  try {
    const file = path.join(dir, "harness.ps1");
    const program = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "$tokens = $null; $errors = $null",
      "$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:FRIDAY_T_SCRIPT, [ref]$tokens, [ref]$errors)",
      `$wantVars = @(${assignments.map((a) => `'${a}'`).join(", ")})`,
      `$wantFns = @(${functions.map((f) => `'${f}'`).join(", ")})`,
      "foreach ($node in $ast.EndBlock.Statements) {",
      "  if ($node -is [System.Management.Automation.Language.AssignmentStatementAst]) {",
      "    $name = $node.Left.Extent.Text.TrimStart('$')",
      "    if ($wantVars -contains $name) { . ([ScriptBlock]::Create($node.Extent.Text)) }",
      "  }",
      "}",
      "$all = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)",
      "foreach ($f in $all) { if ($wantFns -contains $f.Name) { . ([ScriptBlock]::Create($f.Extent.Text)) } }",
      body,
    ].join("\r\n");
    writeFileSync(file, program);
    const run = spawnSync(
      shell!,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
      {
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, FRIDAY_T_SCRIPT: script, ...env },
      },
    );
    return { status: run.status, out: `${run.stdout}${run.stderr}` };
  } finally {
    removeTemp(dir);
  }
}

/** "name=True" lines printed by a harness body. */
function verdicts(out: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0) map[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return map;
}

describe("close-friday.ps1: what it stops and how it answers", () => {
  it("empties the current-directory cache at the start of every scan, so a reused process id is read again", () => {
    const body = closerText.slice(closerText.indexOf("function Get-FridayProcesses {"));
    expect(body.split("\n")[1]!.trim()).toBe("$cwdCache.Clear()");
  });

  it("answers 3 when a FRIDAY process is still running, so any other code means the helper itself could not run", () => {
    expect(closerText.trimEnd().endsWith("exit 3")).toBe(true);
    const code = closerText.replace(/^\s*#.*$/gm, "");
    expect(code).not.toMatch(/\bexit 1\b/);
    // The 64-bit relaunch hands the same answer back, and passes every folder on.
    expect(closerText).toContain("exit $LASTEXITCODE");
    expect(closerText).toContain("if ($HelperRoot) { $again += @('-HelperRoot', $HelperRoot) }");
  });

  it("ends an installed FRIDAY.exe that started it only after the grace period, and never with its tree", () => {
    const fn = closerText.slice(
      closerText.indexOf("function Get-FridayAncestors"),
      closerText.indexOf("function Stop-FridayTrees"),
    );
    expect(fn).toContain("$fridayExe");
    expect(fn).toContain("$PID");
    const stop = closerText.slice(
      closerText.indexOf("function Stop-FridayTrees"),
      closerText.indexOf("function Test-ExclusiveFile"),
    );
    const ancestor = stop.slice(stop.indexOf("if ($Force) {\n    foreach"));
    expect(ancestor).toContain("Get-FridayAncestors");
    expect(ancestor).toContain("'/F'");
    expect(ancestor).not.toContain("'/T'");
    const released = closerText.slice(closerText.indexOf("function Test-FridayReleased"));
    expect(released).toContain("@(Get-FridayAncestors).Count -gt 0");
    expect(closerText).toContain("$remaining = @(Get-FridayProcesses) + @(Get-FridayAncestors)");
  });

  it("names a FRIDAY it cannot read (run as administrator) only while the program's files are still held", () => {
    expect(closerText).toContain(
      "if (-not (Test-FilesFree)) { $hidden = @(Get-HiddenFriday $remaining) }",
    );
    const fn = closerText.slice(
      closerText.indexOf("function Get-HiddenFriday"),
      closerText.indexOf("Stop-FridayTrees $false"),
    );
    // The same process list as every other rule (a 32-bit PowerShell cannot read a 64-bit process's Path), and a
    // process already named as still running is not named a second time.
    expect(fn).toContain("Get-CimInstance Win32_Process");
    expect(fn).toContain("-not $_.ExecutablePath");
    expect(fn).toContain("$ancestors.ContainsKey([int]$_.ProcessId)");
    expect(fn).toContain("$known -notcontains [int]$_.ProcessId");
    expect(closerText).toContain(
      "it runs as administrator; close it from its tray icon or Task Manager",
    );
  });

  it("spares common editors, Git clients and file managers that stand in the folder", () => {
    const owners = closerText.slice(
      closerText.indexOf("$ownerNames = @("),
      closerText.indexOf("$cwdReader"),
    );
    for (const name of [
      "git",
      "nvim",
      "vim",
      "gvim",
      "cursor",
      "zed",
      "lazygit",
      "tortoisegitproc",
      "githubdesktop",
      "7zfm",
      "totalcmd",
      "totalcmd64",
    ])
      expect(owners, name).toContain(`'${name}'`);
  });

  it.runIf(shell !== null)(
    "keeps a FRIDAY Test installed in the same folder, and with -HelperRoot stops only FRIDAY's own helpers",
    () => {
      const base = makeTemp("friday-close-rules-");
      try {
        const rootDir = path.join(base, "root");
        mkdirSync(path.join(rootDir, "TestApp"), { recursive: true });
        writeFileSync(path.join(rootDir, "TestApp", "FRIDAY.exe"), "");
        const body = [
          "$root = [IO.Path]::GetFullPath($env:FRIDAY_T_ROOT).TrimEnd('\\')",
          '$installRoot = "$root\\App"',
          "$ancestors = @{}",
          'function Show($name, $value) { Write-Output ("{0}={1}" -f $name, $value) }',
          "function P($name, $exe, $cmd) { [pscustomobject]@{ Name = $name; ProcessId = 9000; ExecutablePath = $exe; CommandLine = $cmd } }",
          // FRIDAY's own uninstall with the whole root released: FRIDAY Test's folder is skipped, the rest still counts.
          "$roots = @($installRoot, $root); $helperRoots = @()",
          "$skips = @(Get-TestAppSkips)",
          "Show 'skipCount' $skips.Count",
          "Show 'testExe' (Test-UnderRoots \"$root\\TestApp\\FRIDAY.exe\")",
          "Show 'testFolder' (Test-UnderRoots \"$root\\TestApp\")",
          "Show 'runtimeExe' (Test-UnderRoots \"$root\\runtime\\.venv\\python.exe\")",
          "Show 'appExe' (Test-UnderRoots \"$installRoot\\FRIDAY.exe\")",
          "Show 'cmdTestOnly' (Test-CommandLineUnderRoots \"python.exe $root\\TestApp\\resources\\kernel\\main.py\")",
          "Show 'cmdTestAndData' (Test-CommandLineUnderRoots \"python.exe $root\\TestApp\\k.py --data $root\\memory\")",
          "Show 'cmdData' (Test-CommandLineUnderRoots \"llama-server.exe -m $root\\models\\a.gguf\")",
          "Show 'cmdOutside' (Test-CommandLineUnderRoots 'node.exe elsewhere\\x.js')",
          // FRIDAY Test's own uninstall: its folder is the program, so nothing is skipped.
          '$installRoot = "$root\\TestApp"; $roots = @($installRoot, $root)',
          "Show 'skipWhenTest' @(Get-TestAppSkips).Count",
          // The source checkout keeps its code: -HelperRoot only.
          '$installRoot = "$root\\App"; $roots = @($installRoot); $helperRoots = @($root)',
          "$skips = @(Get-TestAppSkips)",
          "Show 'hPython' (Test-HelperRootProcess (P 'python.exe' 'C:\\Python\\python.exe' \"python.exe $root\\kernel\\main.py\"))",
          "Show 'hLlama' (Test-HelperRootProcess (P 'llama-server.exe' 'C:\\T\\llama-server.exe' \"llama-server.exe -m $root\\models\\a.gguf\"))",
          "Show 'hNode' (Test-HelperRootProcess (P 'node.exe' 'C:\\node\\node.exe' \"node.exe $root\\scripts\\dev.cjs\"))",
          "Show 'hGit' (Test-HelperRootProcess (P 'git.exe' 'C:\\Git\\git.exe' \"git.exe -C $root\\src status\"))",
          "Show 'hCode' (Test-HelperRootProcess (P 'Code.exe' 'C:\\VS\\Code.exe' \"Code.exe $root\"))",
          "Show 'hBuiltFriday' (Test-HelperRootProcess (P 'FRIDAY.exe' \"$root\\release\\win-unpacked\\FRIDAY.exe\" 'FRIDAY.exe'))",
          "Show 'hPortable' (Test-HelperRootProcess (P 'FRIDAY.exe' 'C:\\Temp\\x\\FRIDAY.exe' \"FRIDAY.exe --data $root\\memory\"))",
          "Show 'hOtherFriday' (Test-HelperRootProcess (P 'FRIDAY.exe' 'C:\\Other\\FRIDAY.exe' 'FRIDAY.exe'))",
          "Show 'hTestKernel' (Test-HelperRootProcess (P 'python.exe' 'C:\\Python\\python.exe' \"python.exe $root\\TestApp\\k.py\"))",
          "$helperRoots = @()",
          "Show 'hNone' (Test-HelperRootProcess (P 'python.exe' 'C:\\Python\\python.exe' \"python.exe $root\\kernel\\main.py\"))",
        ].join("\r\n");
        const run = harness(
          closer,
          [
            "Get-TestAppSkips",
            "Test-SkippedPath",
            "Test-PathUnder",
            "Test-UnderRoots",
            "Test-CommandLineUnder",
            "Test-CommandLineUnderRoots",
            "Test-HelperRootProcess",
          ],
          ["ownerNames", "helperPrefixes"],
          body,
          { FRIDAY_T_ROOT: rootDir },
        );
        expect(run.status, run.out).toBe(0);
        const got = verdicts(run.out);
        expect(got).toMatchObject({
          skipCount: "1",
          testExe: "False",
          testFolder: "False",
          runtimeExe: "True",
          appExe: "True",
          cmdTestOnly: "False",
          cmdTestAndData: "True",
          cmdData: "True",
          cmdOutside: "False",
          skipWhenTest: "0",
          hPython: "True",
          hLlama: "True",
          hNode: "False",
          hGit: "False",
          hCode: "False",
          hBuiltFriday: "True",
          hPortable: "True",
          hOtherFriday: "False",
          hTestKernel: "False",
          hNone: "False",
        });
      } finally {
        removeTemp(base);
      }
    },
  );
});

describe("remove-source-root-data.ps1: it says when data is left, and cuts links before a delete", () => {
  it("both clean-up paths end on the verdict, never on an unconditional success", () => {
    const code = cleanerText.replace(/^\s*#.*$/gm, "");
    expect(code.trimEnd().endsWith("Exit-WithVerdict $left")).toBe(true);
    const folders = code.slice(
      code.indexOf("if ($Folders) {"),
      code.indexOf("foreach ($name in ($dataFolders + $otherFolders)) { Remove-Contents"),
    );
    expect(folders).toContain("Exit-WithVerdict $left");
    expect(folders).not.toMatch(/\bexit 0\b/);
    expect(code).toContain('Write-Output "Still present: $path"');
  });

  it("the cleaner has one job: no second link remover beside the uninstaller's own walk", () => {
    // The uninstaller cuts links itself (un.FridayUnlinkNested in installer.nsh) before every whole delete.
    expect(cleanerText).not.toContain("UnlinkOnly");
  });

  it.runIf(shell !== null)(
    "names every file left in a data folder and answers 1, and answers 0 when only placeholders remain",
    () => {
      const base = makeTemp("friday-clean-verdict-");
      try {
        mkdirSync(path.join(base, "memory", "deep"), { recursive: true });
        writeFileSync(path.join(base, "memory", ".gitkeep"), "");
        writeFileSync(path.join(base, "memory", "deep", "held.db"), "x");
        mkdirSync(path.join(base, "models", "m"), { recursive: true });
        writeFileSync(path.join(base, "models", "m", "w.gguf"), "x");
        writeFileSync(path.join(base, "models", "m", "README.md"), "x");
        mkdirSync(path.join(base, "clean"), { recursive: true });
        writeFileSync(path.join(base, "clean", ".gitkeep"), "");
        const fns = ["Get-Self", "Test-Link", "Test-Weight", "Get-LeftIn", "Exit-WithVerdict"];
        const vars = ["placeholders", "weightPatterns"];
        const held = harness(
          cleaner,
          fns,
          vars,
          [
            "$b = $env:FRIDAY_T_BASE",
            "$left = @(Get-LeftIn (Join-Path $b 'memory') $false) + @(Get-LeftIn (Join-Path $b 'models') $true)",
            "Exit-WithVerdict $left",
          ].join("\r\n"),
          { FRIDAY_T_BASE: base },
        );
        expect(held.status, held.out).toBe(1);
        expect(held.out).toMatch(/Still present: .*held\.db/);
        expect(held.out).toMatch(/Still present: .*w\.gguf/);
        expect(held.out).not.toContain(".gitkeep");
        expect(held.out).not.toContain("README.md");
        const clean = harness(
          cleaner,
          fns,
          vars,
          [
            "$left = @(Get-LeftIn (Join-Path $env:FRIDAY_T_BASE 'clean') $false)",
            "Exit-WithVerdict $left",
          ].join("\r\n"),
          { FRIDAY_T_BASE: base },
        );
        expect(clean.status, clean.out).toBe(0);
      } finally {
        removeTemp(base);
      }
    },
  );

  const run = (args: string[]) =>
    spawnSync(
      shell!,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", cleaner, ...args],
      {
        encoding: "utf8",
        timeout: 60_000,
      },
    );

  it.runIf(shell !== null)(
    "a full clean-up of a checkout cuts a link in a data folder, keeps what it points at and the code, and answers 0",
    () => {
      const base = makeTemp("friday-clean-full-");
      try {
        const outside = path.join(base, "outside");
        mkdirSync(outside, { recursive: true });
        writeFileSync(path.join(outside, "mine.txt"), "mine");
        const checkout = path.join(base, "checkout");
        for (const [file, text] of [
          ["scripts/build-windows.cmd", "@echo off"],
          ["memory/notes.db", "memory"],
          ["memory/.gitkeep", ""],
          ["models/m/w.gguf", "w"],
          ["src/app.ts", "export {}"],
        ] as const) {
          mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
          writeFileSync(path.join(checkout, file), text);
        }
        symlinkSync(outside, path.join(checkout, "memory", "shared"), linkType);
        const result = run(["-Root", checkout]);
        expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
        expect(existsSync(path.join(checkout, "memory", "notes.db"))).toBe(false);
        expect(existsSync(path.join(checkout, "memory", "shared"))).toBe(false);
        expect(existsSync(path.join(checkout, "memory", ".gitkeep"))).toBe(true);
        expect(existsSync(path.join(checkout, "models", "m", "w.gguf"))).toBe(false);
        expect(readFileSync(path.join(outside, "mine.txt"), "utf8")).toBe("mine");
        expect(readFileSync(path.join(checkout, "src", "app.ts"), "utf8")).toBe("export {}");
        // The named-folder way answers the same.
        writeFileSync(path.join(checkout, "memory", "again.db"), "x");
        expect(run(["-Root", checkout, "-Folders", "memory,models,"]).status).toBe(0);
        expect(existsSync(path.join(checkout, "memory", "again.db"))).toBe(false);
      } finally {
        removeTemp(base);
      }
    },
  );
});
