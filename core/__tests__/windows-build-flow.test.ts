/**
 * The Windows build flow as one chain with nothing optional:
 *   npm run setup  ->  npm run doctor  ->  npm run build:win  ->  FRIDAY BUILD READY
 * Everything here reads scripts as text or runs them with stand-ins; no network, no installs.
 */
import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  it("runs every step, keeps going after a failure and fails when any step failed", () => {
    expect(pkg.scripts["doctor"]).toBe("node scripts/doctor.cjs");
    const lines: string[] = [];
    const out = doctor.runDoctor(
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
    );
    expect(out.ok).toBe(false);
    expect(out.rows.map((row: { name: string; ok: boolean }) => [row.name, row.ok])).toEqual([
      ["a", true],
      ["b", false],
      ["c", false],
      ["d", true],
    ]);
    const text = lines.join("\n");
    expect(text).toContain("FAIL    b (exit 1)");
    expect(text).toContain("FAIL    c (exit 1: boom)");
    expect(text).toContain("DOCTOR FAIL - 2 step(s) did not finish: b, c");
    expect(doctor.runDoctor([{ name: "ok", run: () => ({ status: 0 }) }], () => {}).ok).toBe(true);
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
      "pinned local runners against the newest release",
    ]);
    const source = read("scripts/doctor.cjs");
    expect(source).toContain('node("check-environment.cjs", [');
    expect(source).toContain('"--fix"');
    // Inside setup or the build the confirming pass is a count, not the same table a second time.
    expect(source).toContain("insideAnotherCommand()");
    expect(source).toContain('["--summary"]');
    expect(source).toContain('node("env-registry.cjs", ["repair"])');
    // The models step is the same script the build runs, with the venv Python so Moonshine can be fetched.
    expect(source).toContain('"prefetch-models.cjs"');
    expect(source).toContain("FRIDAY_PYTHON");
    // The EXE's own packs come in setup and Doctor, so the build only reuses the .cache copy.
    expect(source).toContain('node("stage-toolchain.cjs")');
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

  it("requires FFmpeg, Tesseract, the Visual C++ runtime, Ollama and the agent tools there", () => {
    expect(check).toContain("const toolsRequired");
    for (const name of [
      "FFmpeg",
      "Tesseract OCR",
      "Visual C++ 2015-2022 Redistributable",
      "Ollama (local models)",
    ]) {
      const at = check.indexOf(`name: "${name}"`);
      expect(at, name).toBeGreaterThan(-1);
      expect(check.slice(at, at + 120), name).toContain("required: toolsRequired");
    }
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
  it("checks the toolchain first, before npm ci", () => {
    const commands: string[] = pipeline.PHASE_COMMANDS["prepare-environment"];
    expect(commands[0]).toBe("scripts/setup-windows.ps1 -ToolchainOnly");
    expect(commands.indexOf("scripts/check-engines.cjs")).toBe(1);
    const source = read("scripts/build-pipeline.cjs");
    expect(source.indexOf("ensureToolchain(root);")).toBeLessThan(
      source.indexOf('runNode("scripts/check-engines.cjs"'),
    );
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
    expect(text).toContain("FRIDAY BUILD READY - every check passed");
    expect(text).toContain("PASS prepare-environment");
    expect(text).toContain("FRIDAY-Setup-1.1.3.5.exe (300 MB)");
    expect(text).toContain("FRIDAY-Portable-1.1.3.5.exe");
    expect(text).toContain("win-unpacked");
    expect(text).toContain("npm run doctor");
    expect(text).not.toContain("latest.yml");

    const partial = pipeline.parseArgs(["node", "x", "--through", "verify-versions"]);
    expect(pipeline.readySummary(partial, ok).join("\n")).toContain("FRIDAY BUILD PARTIAL");

    const failed = { ok: false, phases: [{ name: "package", status: "failed", detail: "boom" }] };
    const bad = pipeline.readySummary(whole, failed).join("\n");
    expect(bad).toContain("FRIDAY BUILD FAILED");
    expect(bad).toContain("FAIL package");
    expect(bad).not.toContain("READY");

    const skipped = {
      ok: true,
      phases: [{ name: "manifest", status: "skipped", detail: "skipped: no manifest" }],
    };
    expect(pipeline.readySummary(whole, skipped).join("\n")).toContain(
      "every check that applies passed",
    );
  });

  it("prints a long skip reason whole, wrapped under its column, never cut mid-sentence", () => {
    const reason =
      "skipped: a local build stops at a verified, bootable installer (npm run verify:install, or FRIDAY_BUILD_READINESS=1, runs the install-and-chat check)";
    const lines = pipeline.readySummary(pipeline.parseArgs(["node", "x", "--caller", "cmd"]), {
      ok: true,
      phases: [{ name: "readiness", status: "skipped", detail: reason }],
    });
    const body = lines
      .filter((line: string) => line.startsWith("SKIP ") || /^ {28}\S/.test(line))
      .map((line: string) => line.slice(28).trim())
      .join(" ");
    expect(body).toBe(reason);
  });

  it("shows that summary for the CMD pack and npm, not for the release workflows", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).toContain('options.caller === "cmd" || options.caller === "npm"');
  });
});

describe("build-windows.cmd is one clear flow", () => {
  const cmd = read("scripts/build-windows.cmd");

  it("names the chain, prepares a missing toolchain, then runs the one pipeline", () => {
    expect(cmd).toContain("npm run setup");
    expect(cmd).toContain("npm run doctor");
    expect(cmd).toContain("FRIDAY BUILD READY");
    expect(cmd).toContain("Step 1 of 2");
    expect(cmd).toContain("Step 2 of 2");
    expect(cmd).toContain('setup-windows.ps1" -ToolchainOnly');
    expect(cmd).toContain('build-pipeline.cjs" --channel production --caller cmd %*');
  });

  it("stops with the reason and the way forward instead of carrying on", () => {
    expect(cmd).toContain(
      "if errorlevel 1 (echo [FRIDAY] The Windows toolchain could not be prepared",
    );
    expect(cmd).toContain("The build stopped with exit code");
    expect(cmd).toContain("endlocal & exit /b %FRIDAY_BUILD_CODE%");
  });
});

describe("winget output in the setup script", () => {
  const setup = read("scripts/setup-windows.ps1");

  it("goes through one filter that drops spinner and bar frames and keeps the exit code", () => {
    expect(setup).toContain("function Invoke-WingetQuiet");
    expect(setup).toMatch(/Invoke-WingetQuiet @\('install'/);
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
    expect(pipeline).toContain('path.join(cache, "electron-builder")');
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

  it("installs a newer Node.js and npm after the setup process has ended, and makes the next run wait for it", () => {
    expect(setup).toContain("FRIDAY_SETUP_UPDATE_RUNNING_TOOLS");
    // Both winget ids of Node.js are tried, exactly, including a copy winget did not install (the owner's
    // 26.5.1 stayed after setup promised 26.13.1 because only the LTS id was asked).
    expect(setup).toContain("foreach (`$wid in @('OpenJS.NodeJS.LTS', 'OpenJS.NodeJS'))");
    expect(setup).toContain(
      "winget upgrade --id $wid --exact --include-unknown --silent --accept-package-agreements",
    );
    expect(setup).toContain("if ($code -ne -1978335212) { break }");
    // Each tool's outcome is written, and the next run says whether it took effect.
    expect(setup).toContain("friday-running-tools-upgrade.result");
    expect(setup).toContain(
      "Result 'Node.js' '$($item.Installed)' '$($item.Latest)' `$code (Answer 'node.exe')",
    );
    expect(setup).toContain("running-tools-upgrade.cjs') --report");
    expect(setup).toContain("npm.cmd install --global npm@latest");
    expect(setup).toContain("Wait-Process -Id `$id -Timeout 900");
    // The helper waits for this process and for the npm and cmd.exe processes that only wait for it.
    expect(setup).toContain("function Get-WaitIds");
    expect(setup).toContain("-EncodedCommand");
    expect(setup).toContain("-WindowStyle Hidden");
    // The next setup run waits for a helper that is still replacing the files, before it looks at any tool.
    expect(setup).toContain("function Wait-RunningToolsUpgrade");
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

  it("tells Doctor it runs inside setup, so the environment table is not printed twice", () => {
    expect(setup).toContain("$env:FRIDAY_SETUP_RUN = '1'");
    const check = read("scripts/check-environment.cjs");
    expect(check).toContain('process.argv.includes("--summary")');
    expect(check).toContain("components pass");
    // The summary still shows the whole table when something is wrong.
    expect(check).toMatch(
      /summaryOnly =[\s\S]*?missing\.length === 0 &&\s*noticed\.length === 0 &&\s*warned\.length === 0/,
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

describe("the build runs Doctor inside prepare-environment", () => {
  const local = { caller: "cmd", offline: false };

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
        `[friday] ok  ${name}  verified ${hit.minutes} min ago`,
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
      log: (line: string) => (extra.logs ?? []).push(line),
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

  it("keeps the phase count and the order of the first two commands", () => {
    const commands: string[] = pipeline.PHASE_COMMANDS["prepare-environment"];
    expect(pipeline.PHASES).toHaveLength(13);
    expect(commands[0]).toBe("scripts/setup-windows.ps1 -ToolchainOnly");
    expect(commands[1]).toBe("scripts/check-engines.cjs");
    expect(commands[commands.length - 1]).toBe("scripts/doctor.cjs");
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

  it("runs Doctor last as part of setup, and not the three steps it already runs", () => {
    const { order, calls, detail } = run(local, {});
    expect(order).toEqual([
      "toolchain",
      "scripts/check-engines.cjs",
      "plan",
      "npm ci",
      "scripts/ensure-electron.cjs",
      "scripts/prefetch-toolkit.cjs",
      "scripts/setup-python.cjs",
      "scripts/doctor.cjs",
    ]);
    const doctorCall = calls[calls.length - 1];
    expect(doctorCall?.childEnv?.["FRIDAY_SETUP_RUN"]).toBe("1");
    for (const repeated of [
      "scripts/init-runtime.cjs",
      "scripts/check-environment.cjs",
      "scripts/env-registry.cjs",
    ]) {
      expect(order).not.toContain(repeated);
    }
    expect(detail).toContain("Doctor passed");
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

  it("prints the PC plan only for the owner's build, never on CI", () => {
    expect(run(local, {}).order).toContain("plan");
    expect(run(local, { CI: "true" }).order).not.toContain("plan");
    expect(run({ caller: "node", offline: false }, {}).order).not.toContain("plan");
  });

  it("stops the build with the reason when Doctor finds a blocker", () => {
    expect(() => run(local, {}, "scripts/doctor.cjs")).toThrow(
      /Doctor found a blocker.*scripts\/doctor\.cjs failed \(1\).*npm run doctor/s,
    );
  });

  it("runs Doctor as a script that does not repeat the model fetch under FRIDAY_SETUP_RUN=1", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).toContain('childEnv: { ...env, FRIDAY_SETUP_RUN: "1" }');
    expect(source).toMatch(/SELF_DISPLAY = new Set\(\[[^\]]*"scripts\/doctor\.cjs"/s);
    const steps = doctor.STEPS as { name: string; setupVerified?: boolean }[];
    expect(steps.find((s) => s.name === "speech, voice and chat models")?.setupVerified).toBe(true);
  });

  it("runs the agent tools before the Python environment, then the whole Python setup with no phase flag", () => {
    const { calls } = run(local, {});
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
    const { order } = run(local, {}, "", "win32", { stamps, logs });
    expect(order).not.toContain("npm ci");
    expect(order).not.toContain("scripts/ensure-electron.cjs");
    expect(logs).toContain("[friday] ok  node-deps  verified 14 min ago");
    // The steps after it still run in the same order.
    expect(order.slice(-3)).toEqual([
      "scripts/prefetch-toolkit.cjs",
      "scripts/setup-python.cjs",
      "scripts/doctor.cjs",
    ]);
    expect(stamps.recorded.map((entry) => entry.name)).not.toContain("node-deps");
  });

  it("runs a step in full when its stamp is stale, forced, from a failed run, or its files are gone", () => {
    const run1 = (hits: Record<string, number>, env: Record<string, string>, present = true) =>
      run(local, env, "", "win32", { stamps: fakeStamps(hits), present }).order;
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
    run(local, {}, "", "win32", { stamps });
    expect(stamps.recorded).toContainEqual({ name: "node-deps", by: "build" });
    const failed = fakeStamps();
    expect(() =>
      run(local, {}, "scripts/ensure-electron.cjs", "win32", { stamps: failed }),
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
    expect(seen[0]?.slice(1)).toEqual(["--plan", "--delta"]);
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
            `[friday] ok  ${name}  verified ${hit.minutes} min ago`,
        },
      });
      return { ran, logs, recorded, result, asked };
    }

    it("skips the PowerShell pass and prints one line when the stamp is fresh and git and ffmpeg are on PATH", () => {
      const out = toolchain({}, { toolchain: 22 });
      expect(out.ran).toEqual([]);
      expect(out.logs).toEqual(["[friday] ok  toolchain  verified 22 min ago"]);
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
  });

  it("sets FRIDAY_TOOLCHAIN_DONE in the CMD file only after its own -ToolchainOnly run succeeded", () => {
    const cmd = read("scripts/build-windows.cmd");
    const run = cmd.indexOf('setup-windows.ps1" -ToolchainOnly');
    const failure = cmd.indexOf("if errorlevel 1 (echo [FRIDAY] The Windows toolchain could not");
    const flag = cmd.indexOf('set "FRIDAY_TOOLCHAIN_DONE=1"');
    const pipelineCall = cmd.indexOf('node "%CD%\\scripts\\build-pipeline.cjs"');
    expect(run).toBeGreaterThan(-1);
    expect(flag).toBeGreaterThan(failure);
    expect(failure).toBeGreaterThan(run);
    expect(flag).toBeLessThan(pipelineCall);
    expect(cmd).toContain("Step 1 of 2");
    expect(cmd).toContain("Step 2 of 2");
    // CRLF and 7-bit ASCII, and no ")" inside a REM line of the block.
    expect(cmd).toMatch(/\r\n/);
    expect(/[^\x00-\x7f]/.test(cmd)).toBe(false);
  });

  it("does not claim every check passed when notices are open", () => {
    const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
    const phases = [{ name: "prepare-environment", status: "ok", detail: "environment ready" }];
    const notices = [
      { id: "model:a", label: "Chat model", reason: "download failed" },
      { id: "voice:b", label: "Voice", reason: "offline" },
    ];
    const lines: string[] = pipeline.readySummary(whole, { ok: true, phases, notices }, root, {
      readdirSync: () => [],
      statSync: () => ({ size: 0 }),
      existsSync: () => false,
    });
    const headline = lines.find((line) => line.startsWith("FRIDAY BUILD READY")) ?? "";
    expect(headline).toBe(
      "FRIDAY BUILD READY - the build passed; 2 item(s) can be finished later in FRIDAY > Install Manager / Models",
    );
    expect(headline).not.toContain("every check passed");
    expect(lines.some((line) => line.startsWith("NOTICE Chat model"))).toBe(true);
    // No notice: the sentences are the ones that were there before.
    const clean = pipeline
      .readySummary(whole, { ok: true, phases, notices: [] }, root, {
        readdirSync: () => [],
        statSync: () => ({ size: 0 }),
        existsSync: () => false,
      })
      .join("\n");
    expect(clean).toContain(
      "FRIDAY BUILD READY - every check passed and the build is ready to use",
    );
    // A failed build never says READY, notices or not.
    const failed = pipeline.readySummary(whole, { ok: false, phases, notices }, root).join("\n");
    expect(failed).not.toContain("READY");
  });
});
