/**
 * The Windows build flow as one chain with nothing optional:
 *   npm run setup  ->  npm run doctor  ->  npm run build:win  ->  FRIDAY BUILD READY
 * Everything here reads scripts as text or runs them with stand-ins; no network, no installs.
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));
const doctor = require_(path.join(root, "scripts/doctor.cjs"));
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

describe("npm run setup installs everything and nothing is optional", () => {
  const setup = read("scripts/setup-windows.ps1");

  it("treats FFmpeg, Tesseract and the Visual C++ runtime as required", () => {
    expect(setup).toContain("Ensure-RequiredCommand 'FFmpeg'");
    expect(setup).toContain("Ensure-RequiredCommand 'Tesseract OCR'");
    expect(setup).not.toContain("Ensure-OptionalCommand");
    expect(setup).not.toMatch(/remains optional/);
    expect(setup).toContain("could not be installed by any official method");
    expect(setup).toMatch(
      /vcruntime140\.dll[\s\S]*throw 'The Visual C\+\+ Redistributable could not be installed/,
    );
  });

  it("offers a toolchain-only mode that doctor and the build use, and stops on a toolkit failure", () => {
    expect(setup).toMatch(/param\(\s*#[^\n]*\n[\s\S]*\[switch\]\$ToolchainOnly/);
    expect(setup).toContain("if ($ToolchainOnly)");
    expect(setup).toContain("TOOLCHAIN PASS");
    expect(setup.indexOf("if ($ToolchainOnly)")).toBeLessThan(setup.indexOf("npm.cmd ci"));
    expect(setup).toContain("The agent toolkit is not complete");
  });

  it("keeps the floors as floors and installs the latest stable release when one is missing or older", () => {
    expect(setup).toContain("detected, kept");
    expect(setup).toContain("Update-IfNewer");
    expect(setup).toContain("-1978335189");
    expect(setup).toContain("FRIDAY_SETUP_UPDATE");
    expect(setup).toContain("Show-NodeAndNpmLatest");
    expect(setup).toContain("$UpdateIds");
    expect(setup).toContain("Set-UpdateChecked");
    // The python.org fallback stops at the series whose kernel wheels are proven.
    expect(setup).toContain("$Versions.pythonWheelProven");
    expect(setup).toContain("installing the latest stable release");
    expect(setup).toContain("never downgrade");
  });
});

describe("npm run doctor checks, repairs and checks again", () => {
  it("runs every step, keeps going after a failure and fails when any step failed", async () => {
    expect(pkg.scripts["doctor"]).toBe("node scripts/doctor.cjs");
    const lines: string[] = [];
    const out = await doctor.runDoctor(
      [
        { name: "a", run: () => ({ status: 0 }) },
        { name: "b", run: () => ({ status: 1 }) },
        {
          name: "c",
          run: () => {
            throw new Error("boom");
          },
        },
        { name: "d", run: () => ({ status: 0 }) },
      ],
      (line: string) => lines.push(line),
      {},
    );
    expect(out.ok).toBe(false);
    expect(out.rows.map((row: { name: string; ok: boolean }) => [row.name, row.ok])).toEqual([
      ["a", true],
      ["b", false],
      ["c", false],
      ["d", true],
    ]);
    const text = lines.join("\n");
    // Every step is announced as `doctor N/total`, and the table says what happened to each one.
    for (const [index, name] of ["a", "b", "c", "d"].entries())
      expect(text).toContain(`[FRIDAY] doctor ${index + 1}/4: ${name}`);
    expect(text).toMatch(/STILL BROKEN {2}b {5}exit 1\. Next: node scripts\/doctor\.cjs --force/);
    expect(text).toMatch(
      /STILL BROKEN {2}c {5}exit 1: boom\. Next: node scripts\/doctor\.cjs --force/,
    );
    expect(text).toMatch(/KEPT {10}a {5}checked, nothing to repair/);
    expect(text).toContain("DOCTOR FAIL - 2 blockers still broken: b, c");
    expect(lines.every((line) => line.length <= 79)).toBe(true);
    const clean = await doctor.runDoctor(
      [{ name: "ok", run: () => ({ status: 0 }) }],
      () => {},
      {},
    );
    expect(clean.ok).toBe(true);
  });

  it("repairs through the same scripts the build uses, in the right order", () => {
    const order = doctor.STEPS.map((step: { name: string }) => step.name);
    expect(order).toEqual([
      "dependencies",
      "environment check and repair",
      "runtime folders and database",
      "speech, voice and chat models",
      "voice files load and speak",
      "voice stack: runners, models, packages and connections",
      "packs that ship inside the EXE",
      "main-process dependencies",
      "environment registry",
      "local runners against the newest release",
    ]);
    const source = read("scripts/doctor.cjs");
    // The environment rows come from the check as data, and broken ones are repaired by the ONE fix engine.
    expect(source).toContain("check-environment.cjs");
    expect(source).toContain('"--json"');
    expect(source).toContain("doctor-fix.cjs");
    // The build's single pass is `--once`; the voice-stack confirming pass fits the console as a summary.
    expect(source).toContain('"--once"');
    expect(source).toContain('"--summary"');
    expect(source).toContain('node("env-registry.cjs", ["repair"], ');
    // The models step is the same script the build runs, with the venv Python so Moonshine can be fetched.
    expect(source).toContain('"prefetch-models.cjs"');
    expect(source).toContain("FRIDAY_PYTHON");
    // The EXE's own packs come in setup and Doctor, so the build only reuses the .cache copy.
    expect(source).toContain('node("stage-toolchain.cjs", [], ');
    const setup = read("scripts/setup-windows.ps1");
    expect(setup.indexOf("scripts\\stage-toolchain.cjs")).toBeGreaterThan(
      setup.indexOf("scripts\\prefetch-toolkit.cjs"),
    );
  });
});

describe("setup output stays calm on a console", () => {
  it("turns off npm's spinner and pip's per-package lines and bars", () => {
    const setup = read("scripts/setup-windows.ps1");
    expect(setup).toContain("$env:npm_config_progress = 'false'");
    expect(setup).toContain("$env:PIP_PROGRESS_BAR = 'off'");
    const py = read("scripts/setup-python.cjs");
    expect(py).toContain('PIP_QUIET: "1"');
    expect(py).toContain('PIP_PROGRESS_BAR: "off"');
    expect(py).toContain("...process.env");
    const spawn = read("scripts/win-spawn.cjs");
    expect(spawn).toContain('npm_config_progress: "false"');
    expect(spawn.match(/quietNpm\(extra\)/g)?.length).toBe(2);
  });
});

describe("the environment check is strict exactly where the setup installs", () => {
  const check = read("scripts/check-environment.cjs");

  it("requires FFmpeg, Tesseract, the Visual C++ runtime and the agent tools there, and a runner that works", () => {
    expect(check).toContain("const toolsRequired");
    for (const name of ["FFmpeg", "Tesseract OCR", "Visual C++ 2015-2022 Redistributable"]) {
      const at = check.indexOf(`name: "${name}"`);
      expect(at, name).toBeGreaterThan(-1);
      expect(check.slice(at, at + 120), name).toContain("required: toolsRequired");
    }
    // Ollama is the second runner: required there only while llama.cpp, the main one, does not work.
    const at = check.indexOf('name: "Ollama (local models)"');
    expect(at).toBeGreaterThan(-1);
    expect(check.slice(at, at + 120)).toContain("...weight");
    expect(check).toContain("probes.secondRunnerWeight({ toolsRequired, mainRunner })");
    expect(check).not.toMatch(/optional — (media|screen|needed)/);
  });

  it("shows hardware and editions that cannot apply as not applicable, never as a warning", () => {
    expect(check).toContain("not applicable: no NVIDIA GPU");
    expect(check).toContain("not applicable: not available on this Windows edition");
    expect(check).toContain("elevatedRequired");
  });

  it("is switched off with the step that installs the tools (hosted CI, offline, FRIDAY_PREFETCH*=0)", () => {
    expect(toolkit.skipReason({ CI: "true" }, "win32")).not.toBe("");
    expect(toolkit.skipReason({ FRIDAY_OFFLINE: "1" }, "win32")).not.toBe("");
    expect(toolkit.skipReason({ FRIDAY_PREFETCH_TOOLKIT: "0" }, "win32")).not.toBe("");
    expect(toolkit.skipReason({}, "win32")).toBe("");
  });
});

describe("the toolkit skips what cannot apply to this PC", () => {
  it("does not try Windows Sandbox on an edition that lacks it", () => {
    const plan = toolkit.toolkitPlan({
      detected: {
        "Sandbox runner (Windows Sandbox)": {
          installed: false,
          unsupported: true,
          manual: "not available on this Windows edition (Windows 11 Home)",
        },
      },
    });
    const row = plan.find((r: { id: string }) => r.id === "Sandbox runner (Windows Sandbox)");
    expect(row).toMatchObject({ action: "skip" });
    expect(row.note).toBe("skipped: Windows Home has no Windows Sandbox");
    const other = toolkit.toolkitPlan({
      detected: {
        "Sandbox runner (Windows Sandbox)": {
          installed: false,
          unsupported: true,
          manual: "not available on this Windows edition (Windows 10 S)",
        },
      },
    });
    expect(
      other.find((r: { id: string }) => r.id === "Sandbox runner (Windows Sandbox)").note,
    ).toContain("Windows 10 S");
    expect(read("electron/toolchain.cjs")).toContain("unsupported: !verdict.supported");
  });
});

describe("the build starts with the PC and ends with a verdict", () => {
  it("starts with the real setup and one doctor; the other callers check the toolchain before npm ci", () => {
    const commands: string[] = pipeline.PHASE_COMMANDS["prepare-environment"];
    expect(commands[0]).toBe("scripts/setup-windows.ps1");
    expect(commands[1]).toBe("scripts/doctor.cjs --once");
    expect(commands.indexOf("scripts/setup-windows.ps1 -ToolchainOnly")).toBeLessThan(
      commands.indexOf("scripts/check-engines.cjs"),
    );
    expect(commands.indexOf("scripts/check-engines.cjs")).toBeLessThan(
      commands.indexOf("npm ci --no-audit --no-fund"),
    );
    const source = read("scripts/build-pipeline.cjs");
    const at = source.indexOf("ensureToolchain(root, env, platform, {");
    expect(at).toBeGreaterThan(-1);
    const gate = source.indexOf('runNode("scripts/check-engines.cjs"', at);
    expect(gate).toBeGreaterThan(at);
    expect(source.slice(at, gate)).not.toContain("npmCi(");
  });

  it("installs the toolchain on a local Windows PC only, and stops when it cannot", () => {
    expect(pipeline.ensureToolchain(root, {}, "linux")).toContain("Windows only");
    expect(pipeline.ensureToolchain(root, { CI: "true" }, "win32")).toContain("hosted CI");
    expect(pipeline.ensureToolchain(root, { GITHUB_ACTIONS: "true" }, "win32")).toContain(
      "hosted CI",
    );
    const calls: string[][] = [];
    const env: Record<string, string> = { PATH: "C:\\old" };
    expect(
      pipeline.ensureToolchain(root, env, "win32", {
        run: (_cmd: string, args: string[]) => {
          calls.push(args);
          return { status: 0 };
        },
        readPath: () => "C:\\new",
      }),
    ).toBe("toolchain ready");
    expect(calls[0]).toContain("-ToolchainOnly");
    expect((calls[0] ?? []).join(" ")).toContain("setup-windows.ps1");
    expect(env["PATH"]).toBe("C:\\old;C:\\new");
    expect(() =>
      pipeline.ensureToolchain(root, {}, "win32", {
        run: () => ({ status: 1 }),
        readPath: () => "",
      }),
    ).toThrow(/toolchain is not complete/);
  });

  it("stops the build for a blocker only; the toolkit and the models are notices", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).not.toContain("a failure never stops the build");
    expect(source).not.toContain("a tool that cannot be installed stops the build");
    expect(source).toContain("a tool that cannot be installed is a NOTICE");
    // The scripts exit 1 on a blocker (and, only with FRIDAY_SETUP_STRICT=1, on a notice); runNode turns that into a failed phase.
    // It leaves through exitCode (scripts/leave.cjs), never process.exit(), with the same strict verdict.
    expect(read("scripts/prefetch-toolkit.cjs")).toContain(
      "leave(lines.length && strict() ? 1 : 0)",
    );
    expect(read("scripts/prefetch-toolkit.cjs")).not.toContain("process.exit(");
    // The models step leaves through exitCode (see prefetch-models.test.ts), with the same strict verdict.
    expect(read("scripts/prefetch-models.cjs")).toContain("finish(failures && strict() ? 1 : 0)");
  });

  it("prints READY only when the whole recipe ran and every phase passed", () => {
    const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
    const ok = {
      ok: true,
      phases: [
        { name: "prepare-environment", status: "ok", detail: "environment ready" },
        { name: "installer-smoke", status: "ok", detail: "installer smoke passed" },
      ],
    };
    const text = pipeline
      .readySummary(whole, ok, root, {
        readdirSync: () => [
          "FRIDAY-Setup-1.1.3.5.exe",
          "FRIDAY-Portable-1.1.3.5.exe",
          "latest.yml",
        ],
        statSync: () => ({ size: 300 * 1048576 }),
        existsSync: () => true,
      })
      .join("\n");
    expect(text).toContain("FRIDAY BUILD READY - ready to install");
    expect(text).toContain("Every check passed.");
    expect(text).toMatch(/PASS\s+PC, setup and doctor/);
    expect(text).toContain("FRIDAY-Setup-1.1.3.5.exe");
    expect(text).toContain("314.6 MB");
    expect(text).toContain("FRIDAY-Portable-1.1.3.5.exe");
    expect(text).toContain("win-unpacked");
    expect(text).toContain("npm run doctor");
    expect(text).not.toContain("latest.yml");

    const partial = pipeline.parseArgs(["node", "x", "--through", "verify-versions"]);
    expect(pipeline.readySummary(partial, ok).join("\n")).toContain("FRIDAY BUILD PARTIAL");

    const failed = { ok: false, phases: [{ name: "package", status: "failed", detail: "boom" }] };
    const bad = pipeline.readySummary(whole, failed).join("\n");
    expect(bad).toContain("FRIDAY BUILD FAILED");
    expect(bad).toMatch(/FAIL\s+Installer and portable EXE\s+boom/);
    expect(bad).not.toContain("READY");

    const skipped = {
      ok: true,
      phases: [{ name: "manifest", status: "skipped", detail: "skipped: no manifest" }],
    };
    const skippedText = pipeline.readySummary(whole, skipped).join("\n");
    expect(skippedText).toContain("Every check passed.");
    expect(skippedText).not.toMatch(/^SKIP\s/m);
    expect(skippedText).not.toMatch(/optional|not run in this build|\d+ skipped/i);
  });

  it("lists no skipped phase row: the reason of a skip is not printed in the table", () => {
    const reason =
      "skipped: a local build stops at a verified, bootable installer (npm run verify:install, or FRIDAY_BUILD_READINESS=1, runs the install-and-chat check)";
    const lines = pipeline.readySummary(pipeline.parseArgs(["node", "x", "--caller", "cmd"]), {
      ok: true,
      phases: [{ name: "readiness", status: "skipped", detail: reason }],
    });
    expect(lines.findIndex((line: string) => line.startsWith("SKIP "))).toBe(-1);
    expect(lines.join("\n")).not.toContain(reason.slice(9, 60));
    expect(lines.join("\n")).not.toContain("skipped:");
  });

  it("shows that summary for the CMD pack and npm, not for the release workflows", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).toContain('options.caller === "cmd" || options.caller === "npm"');
  });
});

describe("build-windows.cmd is one clear flow", () => {
  const cmd = read("scripts/build-windows.cmd");

  it("names the chain, runs setup, one doctor pass, then the one pipeline", () => {
    expect(cmd).toContain("npm run setup");
    expect(cmd).toContain("npm run doctor");
    expect(cmd).toContain("FRIDAY BUILD READY");
    const parts = ["Part 1 of 3 - setup", "Part 2 of 3 - doctor (one pass)", "Part 3 of 3 - build"];
    const at = parts.map((part) => cmd.indexOf(`echo [FRIDAY] ${part}`));
    for (const index of at) expect(index).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(cmd).not.toContain("Step ");
    expect(cmd).toContain('doctor.cjs" --once');
    expect(cmd).toContain('build-pipeline.cjs" --channel production --caller cmd %*');
  });

  it("stops with the reason and the way forward instead of carrying on", () => {
    expect(cmd).toContain(
      "where node >nul 2>nul || (echo [FRIDAY] Node.js at the engines floor of package.json is still missing after setup",
    );
    expect(cmd).toContain("exit /b 1)");
    expect(cmd).toContain("[FRIDAY] FAILED - exit code %FRIDAY_BUILD_CODE%.");
    expect(cmd).toContain("saved to runtime\\last-build-result.txt in the FRIDAY folder");
    expect(cmd).toContain("release\\BUILD-RESULT.txt too after a green build");
    expect(cmd).toContain("endlocal & exit /b %FRIDAY_BUILD_CODE%");
  });
});

describe("the CMD wrappers never wait for a key", () => {
  const wrappers = ["build-windows.cmd", "setup-windows.cmd", "update-root.cmd", "update-app.cmd"];
  for (const name of wrappers) {
    it(`${name}: no pause, a double-click is relaunched with cmd /k before any exit, CRLF and ASCII`, () => {
      const raw = readFileSync(path.join(root, "scripts", name));
      expect([...raw].every((b) => b < 128)).toBe(true);
      const text = raw.toString("latin1");
      expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
      const lines = text.split("\r\n");
      expect(lines.filter((l) => !/^\s*REM\b/i.test(l)).join("\n")).not.toMatch(/\bpause\b/i);
      expect(text).not.toMatch(/Press any key/i);
      const relaunch = lines.findIndex((l) =>
        /^start "FRIDAY \w+" cmd \/k call "%~f0" %\*$/.test(l),
      );
      expect(relaunch).toBeGreaterThan(-1);
      for (const guard of ["FRIDAY_RELAUNCHED", "CI", "FRIDAY_NO_PAUSE", "npm_lifecycle_event"]) {
        const at = lines.findIndex((l) => l.startsWith(`if defined ${guard} goto :`));
        expect(at, guard).toBeGreaterThan(-1);
        expect(at).toBeLessThan(relaunch);
      }
      // npm run and a program that starts it (cmd /d /s /c) are never relaunched: the exit code must reach the caller
      const sGuard = lines.findIndex((l) =>
        /^echo %CMDCMDLINE% \| find \/i " \/s " >nul && goto :/.test(l),
      );
      expect(sGuard).toBeGreaterThan(-1);
      expect(sGuard).toBeLessThan(relaunch);
      // the first line that can leave the file comes after the relaunch block
      const firstExit = lines.findIndex((l, at) => at > relaunch + 1 && /exit \/b/.test(l));
      expect(firstExit).toBeGreaterThan(relaunch + 1);
      expect(
        lines.slice(0, relaunch).some((l) => /pushd|exit \/b/.test(l) && !/^REM/.test(l)),
      ).toBe(false);
    });
  }

  it("build-windows.cmd still returns the build's exit code after the failure line", () => {
    const lines = read("scripts/build-windows.cmd").split("\n");
    const fail = lines.findIndex((l) => l.includes("[FRIDAY] FAILED - exit code"));
    expect(fail).toBeGreaterThan(-1);
    expect(lines.slice(fail).map((l) => l.trim())).toContain(
      "endlocal & exit /b %FRIDAY_BUILD_CODE%",
    );
  });
});

describe("winget output in the setup script", () => {
  const setup = read("scripts/setup-windows.ps1");

  it("goes through one filter that drops spinner and bar frames and keeps the exit code", () => {
    expect(setup).toContain("function Invoke-WingetQuiet");
    expect(setup).toMatch(/\$installArgs = @\('install'/);
    expect(setup).toContain("Invoke-WingetQuiet $installArgs");
    expect(setup).toMatch(/Invoke-WingetQuiet @\('upgrade'/);
    // No call to winget outside the filter prints a raw progress bar.
    expect(setup.match(/^\s*& winget /gm)?.length ?? 0).toBe(1); // the filter itself
    expect(setup).toContain("& winget @WingetArgs 2>&1");
    expect(setup).toContain("$ErrorActionPreference = 'Continue'");
    // The script stays 7-bit ASCII with CRLF line ends (a console or Windows PowerShell 5.1 reads it).
    expect(/[^\x00-\x7f]/.test(setup)).toBe(false);
    expect(
      setup.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });

  it("also drops the answers its own next line already states, and the licence notice", () => {
    const pattern = /\$script:WingetNoise = '(.*)'/.exec(setup)?.[1] ?? "";
    const noise = new RegExp(pattern, "");
    for (const line of [
      "No available upgrade found.",
      "No newer package versions are available from the configured sources.",
      "This application is licensed to you by its owner.",
      "Microsoft is not responsible for, nor does it grant any licenses to, third-party packages.",
    ])
      expect(noise.test(line), line).toBe(true);
    expect(noise.test("Successfully installed")).toBe(false);
  });

  it("uses a noise pattern that matches frames and spares real lines", () => {
    const match = /const NOISE = '(.*)'/.exec(
      `const NOISE = '${/\$script:WingetNoise = '(.*)'/.exec(setup)?.[1]}'`,
    );
    const noise = new RegExp(match?.[1] ?? "", "");
    for (const frame of [
      "-",
      "\\",
      "|",
      "/",
      "  ",
      "\u2588\u2588\u2588\u2592\u2592  12.0 MB / 40.0 MB",
      "12.0 MB / 40.0 MB",
      "45%",
    ]) {
      expect(noise.test(frame), frame).toBe(true);
    }
    for (const line of [
      "Found Kitware CMake [Kitware.CMake] Version 4.2.0",
      "Starting package install...",
      "Successfully installed",
    ]) {
      expect(noise.test(line), line).toBe(false);
    }
  });
});

describe("installer tools are fetched once, into the cache the build uses", () => {
  it("has no second fetch of electron-builder's tools: ensure-electron fills .cache/electron-builder, which build-pipeline uses", () => {
    const ensure = read("scripts/ensure-electron.cjs");
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(ensure).toContain("fetching installer tools (NSIS) for electron-builder");
    // One folder choice (ensure-electron builderCacheDir) serves setup, the build and a standalone pack.
    expect(ensure).toContain('path.join(base, ".cache", "electron-builder")');
    expect(pipeline).toContain("builderCacheDir({}, root)");
    expect(read("scripts/electron-pack.cjs")).toContain("builderCacheDir(env)");
    // The build removes the winCodeSign cache before each package (its macOS symlinks fail on a normal account),
    // so fetching it earlier gains nothing and a second copy under AppData is a second download.
    expect(pipeline).toContain('path.join(process.env.ELECTRON_BUILDER_CACHE, "winCodeSign")');
    expect(existsSync(path.join(root, "scripts/prewarm-builder-cache.cjs"))).toBe(false);
    expect(read("scripts/setup-windows.ps1")).not.toContain("prewarm-builder-cache");
    expect(read("scripts/doctor.cjs")).not.toContain("prewarm-builder-cache");
  });
});

describe("what a real setup run left unsaid", () => {
  const setup = read("scripts/setup-windows.ps1");

  it("checks that an update really changed the version winget said it installed", () => {
    expect(setup).toContain(
      "function Update-IfNewer([string]$Label, [string[]]$Ids, [string]$Command",
    );
    expect(setup).toMatch(/\$before = if \(\$Command\)/);
    expect(setup).toContain("reported success, but $Command still answers $after");
    expect(setup).toContain("updated from $before to $after");
    // The tools that can be checked pass their command.
    expect(setup).toContain("Update-IfNewer $Label $UpdateIds $Command $VersionArguments");
  });

  it("repeats what only a person can finish in one block after SETUP PASS, including a newer Node.js and npm", () => {
    expect(setup).toContain("function Add-FollowUp");
    expect(setup).toContain("function Write-FollowUps");
    expect(setup.indexOf("SETUP PASS")).toBeLessThan(setup.lastIndexOf("Write-FollowUps"));
    // A newer Node.js or npm is installed by a hidden helper after this window's npm command ends; only when
    // that helper cannot start (or FRIDAY_SETUP_UPDATE_RUNNING_TOOLS=0) is the command named for the person.
    expect(setup).toMatch(/Add-FollowUp "\$\(\$item\.Label\) \$\(\$item\.Latest\) is out/);
    expect(setup.indexOf("Start-RunningToolUpgrades\r\n  Write-FollowUps")).toBeGreaterThan(
      setup.indexOf("SETUP PASS"),
    );
  });

  it("installs a newer Node.js and npm after the setup process has ended, safely, and makes the next run say so", () => {
    expect(setup).toContain("FRIDAY_SETUP_UPDATE_RUNNING_TOOLS");
    // Node.js is NEVER replaced by `winget upgrade` (an MSI upgrade through winget is an uninstall and an install in two
    // runs, and an interrupted second run left the owner's PC without Node.js and npm): the installer of the line is staged
    // and checked while setup runs, then one Windows Installer upgrade runs in a VISIBLE helper window.
    expect(setup).not.toMatch(/winget upgrade --id \$wid/);
    expect(setup).not.toMatch(/winget upgrade[^\r\n]*OpenJS/);
    expect(setup).not.toMatch(/Update-IfNewer 'Node\.js'/);
    expect(setup).not.toContain("-EncodedCommand");
    const start = setup.slice(
      setup.indexOf("function Start-RunningToolUpgrades"),
      setup.indexOf("function Show-NodeAndNpmLatest"),
    );
    expect(start).not.toContain("-WindowStyle Hidden");
    expect(start).toContain("Get-VerifiedNodeInstaller");
    expect(start).toContain("'-NoExit'");
    expect(start).toContain("'-NodeUpgradeState'");
    // the lock is written BEFORE the helper starts, so a command that starts in the gap sees it
    expect(start.indexOf("Set-Content -LiteralPath $script:UpgradeLock -Value $PID")).toBeLessThan(
      start.indexOf("Start-Process -FilePath 'powershell.exe'"),
    );
    // Each tool's outcome is written, and the next run says what happened.
    expect(setup).toContain("friday-running-tools-upgrade.result");
    expect(setup).toContain("running-tools-upgrade.cjs') --report");
    expect(setup).toContain("npm.cmd install --global npm@latest");
    // The helper waits for this process and for the npm and cmd.exe processes that only wait for it.
    expect(setup).toContain("function Get-WaitIds");
    expect(setup).toContain("Wait-Process -Id ([int]$id) -Timeout 900");
    // The next setup run waits for a helper that is still replacing the files (in PowerShell, with no node.exe running).
    expect(setup).toContain("function Wait-RunningToolsUpgrade");
    expect(setup).toContain("function Wait-RunningToolsHelper");
    // Node.js and npm are the first tools looked at (Initialize-NodeRuntime, right after the PC check).
    expect(setup.indexOf("  Wait-RunningToolsUpgrade\r\n")).toBeLessThan(
      setup.indexOf("  Initialize-NodeRuntime\r\n"),
    );
  });

  it("removes a FRIDAY_PYTHON that points at a file that is gone, from the user's own environment only", () => {
    expect(setup).toContain("function Clear-StaleFridayPython");
    expect(setup).toContain("SetEnvironmentVariable('FRIDAY_PYTHON', $null, 'User')");
    expect(setup).not.toContain("SetEnvironmentVariable('FRIDAY_PYTHON', $null, 'Machine')");
    // It runs before the Python tool is looked at, so the Python step never meets the stale value.
    expect(setup.indexOf("  Clear-StaleFridayPython\r\n")).toBeGreaterThan(-1);
    expect(setup.indexOf("  Clear-StaleFridayPython\r\n")).toBeLessThan(
      setup.indexOf("Ensure-Tool 'Python'"),
    );
  });

  it("setup runs no Doctor, shares one run id with it and the build, and its confirming pass is a summary", () => {
    // The one run id (scripts/run-state.cjs): setup begins it, Doctor and the build join it.
    expect(setup).toContain("scripts\\run-state.cjs begin --by setup");
    expect(setup).toContain("$env:FRIDAY_RUN_ID = $id");
    expect(setup).toContain("$env:FRIDAY_RUN_BY = 'setup'");
    expect(setup).toContain("Setup runs no Doctor");
    expect(setup).not.toContain("doctor.cjs");
    expect(setup).not.toContain("FRIDAY_SETUP_RUN");
    expect(read("scripts/build-windows.cmd")).toContain('scripts\\doctor.cjs" --once');
    expect(read("scripts/build-windows.cmd")).toContain("FRIDAY_RUN_ID");
    const check = read("scripts/check-environment.cjs");
    expect(setup).toContain("check-environment.cjs --summary --in-setup");
    expect(check).toContain('process.argv.includes("--summary")');
    expect(check).toContain("components pass");
    // The summary still shows the whole table when something is wrong.
    expect(check).toMatch(
      /summaryOnly =[\s\S]*?missing\.length === 0 &&\s*noticed\.length === 0 &&\s*!warned\.some\(\(c\) => !notThisPc\(c\)\)/,
    );
  });

  it("states honestly that no wake model ships", () => {
    const init = read("scripts/init-runtime.cjs");
    expect(init).not.toContain("bundled wake model not copied");
    expect(init).toContain("no wake model is installed");
  });

  it("uses the copy of a tool that setup chose to run first when it names its version", () => {
    const check = read("scripts/check-environment.cjs");
    expect(check).toContain("managedPath.readFirst(");
    expect(check).toContain("managedPath.withFirstPath(process.env.PATH, first)");
  });
});

describe("the build runs setup and doctor once inside prepare-environment", () => {
  const local = { caller: "cmd", offline: false };
  // The old list runs on the owner's PC only when the build is offline (the stamps are read and written there).
  const offlineLocal = { caller: "cmd", offline: true };
  // Every build gets a run-state folder of its own (two builds in the same second would share a run id).
  const stateRoots: string[] = [];
  const freshStateRoot = () => {
    const made = mkdtempSync(path.join(os.tmpdir(), "friday-build-flow-state-"));
    stateRoots.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of stateRoots.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  type Call = { script: string; args: string[]; childEnv?: Record<string, string> };
  type Stamps = ReturnType<typeof fakeStamps>;
  /** The verified-stamp record as the build sees it: `fresh` answers from `hits`, `record` is remembered. */
  function fakeStamps(hits: Record<string, number> = {}) {
    const recorded: { name: string; by: string | undefined }[] = [];
    const asked: { name: string; minutes: number }[] = [];
    return {
      recorded,
      asked,
      verifiedMinutes: (env: Record<string, string> = {}) =>
        Number(env["FRIDAY_VERIFIED_MINUTES"]) > 0 ? Number(env["FRIDAY_VERIFIED_MINUTES"]) : 360,
      fresh: (name: string, minutes: number) => {
        asked.push({ name, minutes });
        const age = hits[name];
        return age === undefined || age > minutes ? null : { minutes: age, by: "setup", at: "x" };
      },
      record: (name: string, o: { by?: string } = {}) => {
        recorded.push({ name, by: o.by });
        return true;
      },
      stageLine: (name: string, hit: { minutes: number }) =>
        `[FRIDAY] ok  ${name}  verified ${hit.minutes} min ago`,
    };
  }
  function run(
    options: Record<string, unknown>,
    env: Record<string, string>,
    fail = "",
    platform = "win32",
    extra: { stamps?: Stamps; present?: boolean; logs?: string[] } = {},
  ) {
    const calls: Call[] = [];
    const order: string[] = [];
    const stamps = extra.stamps ?? fakeStamps();
    const detail = pipeline.prepareEnvironment(options, "/repo", {
      env,
      platform,
      stamps,
      nodeModulesCurrent: () => extra.present ?? true,
      stateRoot: freshStateRoot(),
      log: (line: string) => (extra.logs ?? []).push(line),
      runSetup: () => {
        order.push("setup");
        return 0;
      },
      ensureToolchain: () => order.push("toolchain"),
      npmCi: () => order.push("npm ci"),
      printPlan: () => order.push("plan"),
      runNode: (
        script: string,
        args: string[],
        _root: string,
        deps: { childEnv?: Record<string, string> } = {},
      ) => {
        order.push(script);
        calls.push({ script, args, ...(deps.childEnv ? { childEnv: deps.childEnv } : {}) });
        if (script === fail) throw new Error(`${script} failed (1)`);
        return { notice: false };
      },
    });
    return { calls, order, detail };
  }

  it("keeps the phase count and puts the real setup and one doctor first", () => {
    const commands: string[] = pipeline.PHASE_COMMANDS["prepare-environment"];
    expect(pipeline.PHASES).toHaveLength(13);
    expect(commands[0]).toBe("scripts/setup-windows.ps1");
    expect(commands[1]).toBe("scripts/doctor.cjs --once");
    expect(commands).toContain("scripts/check-engines.cjs");
    expect(commands.filter((command) => command.startsWith("scripts/doctor.cjs"))).toHaveLength(1);
  });

  it("keeps the old three steps and runs no Doctor or plan print off Windows", () => {
    const { order } = run(local, {}, "", "linux");
    expect(order).not.toContain("scripts/doctor.cjs");
    expect(order).not.toContain("plan");
    for (const step of [
      "scripts/init-runtime.cjs",
      "scripts/check-environment.cjs",
      "scripts/env-registry.cjs",
    ]) {
      expect(order).toContain(step);
    }
    expect(pipeline.doctorSkip(local, {}, "linux")).toMatch(/Windows only/);
    expect(pipeline.doctorSkip(local, {}, "win32")).toBe("");
  });

  it("runs setup then ONE doctor --once then the engines gate, and none of the steps they already ran", () => {
    // The npm build runs setup itself; the cmd's setup is part 1 and is never repeated (build-flow-one-doctor.test.ts).
    const { order, calls, detail } = run({ caller: "npm", offline: false }, {});
    expect(order).toEqual(["setup", "scripts/doctor.cjs", "scripts/check-engines.cjs"]);
    expect(calls.find((call) => call.script === "scripts/doctor.cjs")?.args).toEqual(["--once"]);
    for (const repeated of [
      "toolchain",
      "plan",
      "npm ci",
      "scripts/ensure-electron.cjs",
      "scripts/prefetch-toolkit.cjs",
      "scripts/setup-python.cjs",
      "scripts/init-runtime.cjs",
      "scripts/check-environment.cjs",
      "scripts/env-registry.cjs",
    ]) {
      expect(order).not.toContain(repeated);
    }
    expect(detail).toContain("setup and doctor ran once");
  });

  it("is the npm build too, and is skipped on CI, for other callers and offline", () => {
    expect(run({ caller: "npm", offline: false }, {}).order).toContain("scripts/doctor.cjs");
    const kept = [
      "scripts/init-runtime.cjs",
      "scripts/check-environment.cjs",
      "scripts/env-registry.cjs",
    ];
    for (const [options, env] of [
      [local, { CI: "true" }],
      [local, { GITHUB_ACTIONS: "true" }],
      [{ caller: "release", offline: false }, {}],
      [{ caller: "node", offline: false }, {}],
      [{ caller: "cmd", offline: true }, {}],
      [local, { FRIDAY_OFFLINE: "1" }],
    ] as [Record<string, unknown>, Record<string, string>][]) {
      const { order, detail } = run(options, env);
      expect(order, JSON.stringify([options, env])).not.toContain("scripts/doctor.cjs");
      // The steps Doctor would have run stay in the build when Doctor does not run.
      for (const script of kept) expect(order).toContain(script);
      expect(detail).toBe("environment ready");
    }
    expect(pipeline.doctorSkip(local, {}, "win32")).toBe("");
    expect(pipeline.doctorSkip(local, { CI: "1" }, "win32")).toContain("CI");
  });

  it("prints the PC plan only on the owner's offline build (setup printed it otherwise), never on CI", () => {
    expect(run(local, {}).order).not.toContain("plan");
    expect(run(offlineLocal, {}).order).toContain("plan");
    expect(run(local, { CI: "true" }).order).not.toContain("plan");
    expect(run({ caller: "node", offline: false }, {}).order).not.toContain("plan");
  });

  it("keeps building when Doctor leaves something open: a NOTICE, never a stop", () => {
    const logs: string[] = [];
    let result: ReturnType<typeof run> | undefined;
    expect(() => {
      result = run(local, {}, "scripts/doctor.cjs", "win32", { logs });
    }).not.toThrow();
    expect(result?.order).toContain("scripts/check-engines.cjs");
    expect(logs.join(" ").replace(/\s+/g, " ")).toMatch(/NOTICE Doctor could not finish/);
  });

  it("runs Doctor once as `doctor.cjs --once` with the run id in its environment, never a stop line", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).toContain('"scripts/doctor.cjs", ["--once"]');
    expect(source).toContain('childEnv: { ...env, FRIDAY_PLAN_READONLY: "1" }');
    expect(source).not.toContain("Doctor found a blocker");
    expect(source).not.toContain('childEnv: { ...env, FRIDAY_SETUP_RUN: "1" }');
    expect(source).toMatch(/SELF_DISPLAY = new Set\(\[[^\]]*"scripts\/doctor\.cjs"/s);
  });

  it("runs the agent tools before the Python environment, then the whole Python setup with no phase flag", () => {
    const { calls } = run(local, { CI: "true" });
    const scripts = calls.map((call) => call.script);
    expect(scripts.indexOf("scripts/prefetch-toolkit.cjs")).toBeLessThan(
      scripts.indexOf("scripts/setup-python.cjs"),
    );
    // No flag = every phase in the canonical order; the repair in check-environment calls it the same way.
    expect(calls.find((call) => call.script === "scripts/setup-python.cjs")?.args).toEqual([]);
    expect(calls.find((call) => call.script === "scripts/prefetch-toolkit.cjs")?.args).toEqual([
      "--no-update",
    ]);
    expect(read("scripts/build-pipeline.cjs")).toContain(
      'runNode("scripts/setup-python.cjs", [], root)',
    );
  });

  it("names the build the owner of the closing blocks and shares one open-items list file with every step", () => {
    const env: Record<string, string> = {};
    run(local, env);
    expect(env["FRIDAY_SUMMARY_OWNER"]).toBe("build");
    expect(env["FRIDAY_NOTICE_LIST_FILE"]).toMatch(/friday-notices-listed/);
    const kept: Record<string, string> = { FRIDAY_NOTICE_LIST_FILE: "/tmp/mine.json" };
    run(local, kept);
    expect(kept["FRIDAY_NOTICE_LIST_FILE"]).toBe("/tmp/mine.json");
    const other: Record<string, string> = { FRIDAY_SUMMARY_OWNER: "doctor" };
    run(local, other);
    expect(other["FRIDAY_SUMMARY_OWNER"]).toBe("doctor");
  });

  it("removes the open-items record it made at the end, and leaves one the caller named", () => {
    const env: Record<string, string> = {};
    run(local, env);
    const made = env["FRIDAY_NOTICE_LIST_FILE"] as string;
    mkdirSync(path.dirname(made), { recursive: true });
    writeFileSync(made, "[]");
    pipeline.dropNoticeListFile(env);
    expect(existsSync(made)).toBe(false);
    const mine = path.join(os.tmpdir(), `friday-keep-${process.pid}.json`);
    writeFileSync(mine, "[]");
    pipeline.dropNoticeListFile({ FRIDAY_NOTICE_LIST_FILE: mine });
    expect(existsSync(mine)).toBe(true);
    rmSync(mine, { force: true });
    expect(read("scripts/build-pipeline.cjs")).toMatch(
      /runPipeline\(options\);\s*dropNoticeListFile\(\)/,
    );
  });

  it("prints ONE line and runs neither npm ci nor the Electron check when node-deps is verified and in place", () => {
    const logs: string[] = [];
    const stamps = fakeStamps({ "node-deps": 14 });
    const { order } = run(offlineLocal, {}, "", "win32", { stamps, logs });
    expect(order).not.toContain("npm ci");
    expect(order).not.toContain("scripts/ensure-electron.cjs");
    expect(logs).toContain("[FRIDAY] ok  node-deps  verified 14 min ago");
    // The steps after it still run in the same order.
    expect(order.slice(-5)).toEqual([
      "scripts/prefetch-toolkit.cjs",
      "scripts/setup-python.cjs",
      "scripts/init-runtime.cjs",
      "scripts/check-environment.cjs",
      "scripts/env-registry.cjs",
    ]);
    expect(stamps.recorded.map((entry) => entry.name)).not.toContain("node-deps");
  });

  it("runs a step in full when its stamp is stale, forced, from a failed run, or its files are gone", () => {
    const run1 = (hits: Record<string, number>, env: Record<string, string>, present = true) =>
      run(offlineLocal, env, "", "win32", { stamps: fakeStamps(hits), present }).order;
    // Stale: older than FRIDAY_VERIFIED_MINUTES (default 360) -> the window is passed on, not hard-coded.
    expect(run1({ "node-deps": 400 }, {})).toContain("npm ci");
    expect(run1({ "node-deps": 100 }, { FRIDAY_VERIFIED_MINUTES: "30" })).toContain("npm ci");
    expect(run1({ "node-deps": 100 }, { FRIDAY_VERIFIED_MINUTES: "200" })).not.toContain("npm ci");
    // Forced.
    expect(run1({ "node-deps": 1 }, { FRIDAY_FORCE: "1" })).toContain("npm ci");
    // Presence check misses (node_modules is gone or older than the lock): the stamp is not believed.
    expect(run1({ "node-deps": 1 }, {}, false)).toContain("npm ci");
    // No stamp at all.
    expect(run1({}, {})).toContain("npm ci");
  });

  it("stamps node-deps as the build's after a clean install, and not after a failure", () => {
    const stamps = fakeStamps();
    run(offlineLocal, {}, "", "win32", { stamps });
    expect(stamps.recorded).toContainEqual({ name: "node-deps", by: "build" });
    const failed = fakeStamps();
    expect(() =>
      run(offlineLocal, {}, "scripts/ensure-electron.cjs", "win32", { stamps: failed }),
    ).toThrow();
    expect(failed.recorded.map((entry) => entry.name)).not.toContain("node-deps");
  });

  it("never touches the stamps off the owner's Windows PC", () => {
    const stamps = fakeStamps({ "node-deps": 1 });
    const { order } = run({ caller: "node", offline: false }, {}, "", "win32", { stamps });
    expect(order).toContain("npm ci");
    expect(stamps.asked).toEqual([]);
    expect(stamps.recorded).toEqual([]);
  });

  it("prints the plan once and sets FRIDAY_PLAN_PRINTED only after it printed", () => {
    const env: Record<string, string> = {};
    const seen: string[][] = [];
    expect(
      pipeline.printPcPlan("/repo", env, (_cmd: string, args: string[]) => {
        seen.push(args);
        return { status: 0 };
      }),
    ).toBe("printed");
    expect(seen[0]?.[0]).toMatch(/prefetch-models\.cjs$/);
    // Setup printed and recorded the plan: the build prints only the rows that changed since (the whole table when none).
    expect(seen[0]?.slice(1)).toEqual(["--plan", "--delta", "--read-only"]);
    expect(env["FRIDAY_PLAN_PRINTED"]).toBe("1");
    expect(pipeline.printPcPlan("/repo", env, () => ({ status: 0 }))).toBe("already printed");
    const failed: Record<string, string> = {};
    expect(pipeline.printPcPlan("/repo", failed, () => ({ status: 1 }))).toBe("not printed");
    expect(failed["FRIDAY_PLAN_PRINTED"]).toBeUndefined();
    expect(
      pipeline.printPcPlan("/repo", failed, () => {
        throw new Error("boom");
      }),
    ).toBe("not printed");
  });
});

describe("the toolchain pass is not run twice and the headline stays honest", () => {
  it("skips the second PowerShell run when the CMD file already did it, and still merges PATH", () => {
    const calls: string[][] = [];
    const env: Record<string, string> = { PATH: "C:\\old", FRIDAY_TOOLCHAIN_DONE: "1" };
    expect(
      pipeline.ensureToolchain(root, env, "win32", {
        run: (_cmd: string, args: string[]) => {
          calls.push(args);
          return { status: 0 };
        },
        readPath: () => "C:\\new",
      }),
    ).toBe("toolchain ready");
    expect(calls).toEqual([]);
    expect(env["PATH"]).toBe("C:\\old;C:\\new");
    // Without the flag the pass still runs, and a failure still stops the build.
    expect(() =>
      pipeline.ensureToolchain(root, {}, "win32", {
        run: () => ({ status: 1 }),
        readPath: () => "",
      }),
    ).toThrow(/toolchain is not complete/);
  });

  describe("a verified toolchain is one line", () => {
    const tools = ["C:\\bin\\git.exe", "C:\\bin\\ffmpeg.exe"];
    function toolchain(
      env: Record<string, string>,
      hits: Record<string, number>,
      present: string[] = tools,
      extra: Record<string, unknown> = {},
    ) {
      const ran: string[][] = [];
      const logs: string[] = [];
      const recorded: { name: string; by: string | undefined }[] = [];
      const asked: number[] = [];
      const result = pipeline.ensureToolchain(root, { PATH: "C:\\bin", ...env }, "win32", {
        run: (_cmd: string, args: string[]) => {
          ran.push(args);
          return { status: 0 };
        },
        readPath: () => "",
        exists: (file: string) => present.includes(file),
        log: (line: string) => logs.push(line),
        ...extra,
        stamps: {
          verifiedMinutes: () => 360,
          fresh: (name: string, minutes: number) => {
            asked.push(minutes);
            const age = hits[name];
            return age === undefined || age > minutes ? null : { minutes: age, by: "setup" };
          },
          record: (name: string, o: { by?: string } = {}) => {
            recorded.push({ name, by: o.by });
            return true;
          },
          stageLine: (name: string, hit: { minutes: number }) =>
            `[FRIDAY] ok  ${name}  verified ${hit.minutes} min ago`,
        },
      });
      return { ran, logs, recorded, result, asked };
    }

    it("skips the PowerShell pass and prints one line when the stamp is fresh and git and ffmpeg are on PATH", () => {
      const out = toolchain({}, { toolchain: 22 });
      expect(out.ran).toEqual([]);
      expect(out.logs).toEqual(["[FRIDAY] ok  toolchain  verified 22 min ago"]);
      expect(out.result).toBe("toolchain ready");
    });

    it("runs the pass in full when a tool is gone, when forced, or when nothing was verified", () => {
      expect(toolchain({}, { toolchain: 22 }, ["C:\\bin\\git.exe"]).ran).toHaveLength(1);
      expect(toolchain({ FRIDAY_FORCE: "1" }, { toolchain: 22 }).ran).toHaveLength(1);
      expect(toolchain({}, {}).ran).toHaveLength(1);
      expect(toolchain({}, { toolchain: 500 }).ran).toHaveLength(1);
    });

    it("stamps the toolchain as the build's after a clean pass, unless the pass stamped it itself", () => {
      const out = toolchain({}, {});
      expect(out.recorded).toEqual([{ name: "toolchain", by: "build" }]);
      // The pass wrote its own stamp a moment ago (fresh within a minute): it is not overwritten.
      expect(toolchain({}, { toolchain: 0 }, []).recorded).toEqual([]);
    });

    it("writes no toolchain stamp when the pass left an open toolchain notice", () => {
      const out = toolchain({}, {}, undefined, { openToolchainNotices: () => true });
      expect(out.result).toBe("toolchain ready");
      expect(out.recorded).toEqual([]);
    });
  });

  it("the CMD file runs setup, checks node, then one doctor pass, and no longer runs a toolchain pass of its own", () => {
    const cmd = read("scripts/build-windows.cmd");
    const setup = cmd.search(/-File "%~dp0setup-windows\.ps1"\r?\n/);
    const nodeCheck = cmd.indexOf(
      "where node >nul 2>nul || (echo [FRIDAY] Node.js at the engines floor of package.json is still",
    );
    const doctorRun = cmd.indexOf('doctor.cjs" --once');
    const pipelineCall = cmd.indexOf('node "%CD%\\scripts\\build-pipeline.cjs"');
    expect(setup).toBeGreaterThan(-1);
    expect(nodeCheck).toBeGreaterThan(setup);
    expect(doctorRun).toBeGreaterThan(nodeCheck);
    expect(pipelineCall).toBeGreaterThan(doctorRun);
    expect(cmd).not.toContain("-ToolchainOnly");
    expect(cmd).not.toContain("Step ");
    // CRLF and 7-bit ASCII.
    expect(cmd).toMatch(/\r\n/);
    expect(/[^\x00-\x7f]/.test(cmd)).toBe(false);
  });

  it("does not claim every check passed when notices are open", () => {
    const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
    const phases = [{ name: "prepare-environment", status: "ok", detail: "environment ready" }];
    const notices = [
      { id: "model:a", label: "Chat model", reason: "download failed", required: true },
      { id: "voice:b", label: "Voice", reason: "offline", required: true },
    ];
    const lines: string[] = pipeline.readySummary(whole, { ok: true, phases, notices }, root, {
      readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe"],
      statSync: () => ({ size: 300 * 1048576 }),
      existsSync: () => true,
    });
    const headline = lines.find((line) => line.startsWith("FRIDAY BUILD READY")) ?? "";
    expect(headline).toBe("FRIDAY BUILD READY - ready to install");
    const said = lines.join(" ").replace(/\s+/g, " ");
    expect(said).toContain("The build passed. 2 items left to finish later");
    expect(said).not.toContain("Every check passed");
    expect(lines.some((line) => /^NOTICE\s+Open items/.test(line))).toBe(true);
    expect(lines.some((line) => /^Chat model\s/.test(line))).toBe(true);
    // No notice: the sentences are the ones that were there before.
    const clean = pipeline
      .readySummary(whole, { ok: true, phases, notices: [] }, root, {
        readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe"],
        statSync: () => ({ size: 300 * 1048576 }),
        existsSync: () => true,
      })
      .join("\n");
    expect(clean).toContain("FRIDAY BUILD READY - ready to install");
    expect(clean).toContain("Every check passed.");
    // A failed build never says READY, notices or not.
    const failed = pipeline.readySummary(whole, { ok: false, phases, notices }, root).join("\n");
    expect(failed).not.toContain("READY");
  });
});
