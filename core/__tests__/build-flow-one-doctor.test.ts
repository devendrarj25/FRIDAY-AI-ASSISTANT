/**
 * `npm run build:win` is three parts in one run: Part 1 the real setup, Part 2 ONE `doctor --once`, Part 3 the 13
 * phases. Setup and doctor never repeat inside the build, a doctor leftover is a NOTICE (the build goes on), and the
 * end is a FRIDAY BUILD READY table that says what was built, what passed and what is left. The hosted CI path keeps
 * its own commands. Injected runners and a temp root: no real build, no real PowerShell.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));
const runState = require_(path.join(root, "scripts/run-state.cjs"));
const table = require_(path.join(root, "scripts/console-table.cjs"));
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const RUN_ID = "build-0123456789abcdef";
const local = { caller: "cmd", offline: false };

let home = "";
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "friday-build-one-doctor-"));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("a one-line block of a cmd file never holds a bracket in its text", () => {
  // cmd closes `( ... )` at the FIRST `)` it sees: `|| (echo Node.js (the floor) was not found & exit /b 1)` ends at "floor"
  // and the rest is run as a command ("was was unexpected at this time", exit 255, seen on a hosted runner). A bracket
  // in a message of such a block must be reworded; Linux cannot run cmd, so the text is read here.
  const files = fs
    .readdirSync(path.join(root, "scripts"))
    .filter((name) => /\.(cmd|bat)$/i.test(name))
    .map((name) => `scripts/${name}`);

  it("finds the cmd files it guards", () => {
    expect(files).toContain("scripts/build-windows.cmd");
  });

  for (const file of files) {
    it(`${file}: no ( or ) inside the text of a one-line ( ... ) block`, () => {
      const offenders: string[] = [];
      read(file)
        .split(/\r?\n/)
        .forEach((line, index) => {
          if (/^\s*(rem\b|::)/i.test(line)) return;
          const block = /(?:\|\||&&|^\s*if\b[^()]*?)\s\(([^\n]*)\)\s*$/i.exec(line);
          if (block && /[()]/.test(block[1] ?? ""))
            offenders.push(`${file}:${index + 1} ${line.trim()}`);
        });
      expect(offenders).toEqual([]);
    });
  }
});

describe("build-windows.cmd is three parts", () => {
  const cmd = read("scripts/build-windows.cmd");

  it("prints the three Part labels in order and no Step text", () => {
    const one = cmd.indexOf("echo [FRIDAY] Part 1 of 3 - setup");
    const two = cmd.indexOf("echo [FRIDAY] Part 2 of 3 - doctor (one pass)");
    const three = cmd.indexOf("echo [FRIDAY] Part 3 of 3 - build");
    expect(one).toBeGreaterThan(-1);
    expect(two).toBeGreaterThan(one);
    expect(three).toBeGreaterThan(two);
    expect(cmd).not.toContain("Step ");
    expect(cmd.match(/Part [123] of 3/g)).toHaveLength(3);
  });

  it("runs the full setup, then doctor --once exactly once, then the pipeline", () => {
    expect(cmd.match(/doctor\.cjs" --once|doctor\.cjs --once/g)).toHaveLength(1);
    const setup =
      cmd.slice(cmd.indexOf("Part 1 of 3")).search(/setup-windows\.ps1"\r?\n/) +
      cmd.indexOf("Part 1 of 3");
    expect(setup).toBeGreaterThan(cmd.indexOf("Part 1 of 3"));
    expect(setup).toBeLessThan(cmd.indexOf("Part 2 of 3"));
    expect(cmd.indexOf("--once")).toBeGreaterThan(cmd.indexOf("Part 2 of 3"));
    expect(cmd.indexOf("--once")).toBeLessThan(cmd.indexOf("Part 3 of 3"));
    expect(cmd).toContain('build-pipeline.cjs" --channel production --caller cmd %*');
    expect(cmd.indexOf('node "%CD%\\scripts\\build-pipeline.cjs"')).toBeGreaterThan(
      cmd.indexOf("Part 3 of 3"),
    );
  });

  it("asks the recorded readiness first: ready skips both parts, not ready runs doctor once and never setup again", () => {
    const gate = cmd.indexOf('scripts\\build-gate.cjs"');
    expect(gate).toBeGreaterThan(cmd.indexOf("if defined FRIDAY_ON_CI goto"));
    expect(gate).toBeLessThan(cmd.indexOf("Part 1 of 3"));
    // 0 = ready (both skipped), 10 = doctor once (setup skipped), anything else = setup then doctor.
    expect(cmd).toMatch(/GATE_CODE%"=="0" goto :friday_gate_ready/);
    expect(cmd).toMatch(/GATE_CODE%"=="10" set "FRIDAY_SKIP_SETUP=1" & goto :friday_part2_only/);
    const ready = cmd.slice(
      cmd.lastIndexOf(":friday_gate_ready"),
      cmd.lastIndexOf(":friday_ci_skip"),
    );
    expect(ready).toContain('set "FRIDAY_SKIP_SETUP=1"');
    expect(ready).toContain('set "FRIDAY_SKIP_DOCTOR=1"');
    expect(ready).toContain("goto :friday_build_start");
    // A required item still open after doctor ends the run before the build phases.
    // Doctor already ran and left a required item open (gate code 30): the run ends at once, Doctor is not repeated.
    expect(cmd).toMatch(
      /GATE_CODE%"=="30" \(node "%CD%\\scripts\\build-gate\.cjs" --final & call :friday_quickedit_restore & popd & exit \/b 1\)/,
    );
    const after = cmd.indexOf('build-gate.cjs" --final', cmd.indexOf("--once"));
    expect(after).toBeGreaterThan(cmd.indexOf("--once"));
    expect(after).toBeLessThan(cmd.indexOf("Part 3 of 3"));
    expect(cmd).toMatch(
      /--final\r?\nif not "%ERRORLEVEL%"=="0" \(call :friday_quickedit_restore & popd & exit \/b 1\)/,
    );
    // The cmd never tells the owner to run the commands Doctor just tried.
    expect(cmd).not.toMatch(/run npm run doctor and this file again/);
  });

  it("skips Parts 1 and 2 on hosted CI before either starts, with one printed reason", () => {
    const guard = cmd.indexOf("GITHUB_ACTIONS");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(cmd.indexOf("Part 1 of 3"));
    expect(cmd).toMatch(/if defined CI /);
    expect(cmd).toMatch(/if defined FRIDAY_ON_CI goto /);
    expect(cmd.indexOf("if defined FRIDAY_ON_CI goto")).toBeLessThan(cmd.indexOf("Part 1 of 3"));
    expect(cmd).toMatch(/hosted CI[^\r\n]*setup and doctor/i);
  });

  it("sets FRIDAY_RUN_ID only when it is absent, and names the build as the owner of the run", () => {
    expect(cmd).toMatch(/if not defined FRIDAY_RUN_ID /);
    expect(cmd).toContain("NewGuid().ToString('N')");
    expect(cmd).toContain('set "FRIDAY_RUN_ID=build-');
    expect(cmd).toMatch(/if not defined FRIDAY_RUN_BY set "FRIDAY_RUN_BY=build"/);
    // The id exists before Part 1 starts, so setup, doctor and the pipeline share it.
    expect(cmd.indexOf("FRIDAY_RUN_ID=build-")).toBeLessThan(cmd.indexOf("Part 1 of 3"));
    // The run id is made on the owner's PC only: the hosted jobs do not touch it.
    expect(cmd.indexOf("FRIDAY_RUN_ID=build-")).toBeGreaterThan(
      cmd.indexOf("if defined FRIDAY_ON_CI goto"),
    );
  });

  it("goes on after a failed setup when node runs, and stops with the reason when it does not", () => {
    expect(cmd).toMatch(/NOTICE[^\r\n]*setup/);
    expect(cmd).toContain("where node");
    expect(cmd).toContain("%ProgramFiles%\\nodejs");
    expect(cmd).toContain("exit /b 1");
  });

  it("Ctrl+C in setup (exit 130) stops the build before doctor, like Ctrl+C in doctor", () => {
    const lines = cmd.split(/\r?\n/);
    const at = lines.findIndex((line) => /FRIDAY_SETUP_CODE%"=="130"/.test(line));
    expect(at, "a setup 130 line").toBeGreaterThan(-1);
    const line = lines[at] as string;
    expect(line).toContain("call :friday_quickedit_restore");
    expect(line).toContain("popd");
    expect(line).toContain("exit /b 130");
    // it sits right after setup and before the NOTICE, the node check and Part 2
    expect(at).toBeGreaterThan(
      cmd
        .split(/\r?\n/)
        .findIndex((l) => l.includes('setup-windows.ps1"') && !l.includes("-QuickEdit")),
    );
    expect(at).toBeLessThan(lines.findIndex((l) => l.includes("Part 2 of 3")));
    expect(at).toBeLessThan(lines.findIndex((l) => /NOTICE[^\r\n]*setup/.test(l)));
    // every other setup code stays a NOTICE
    expect(cmd).toMatch(/if not "%FRIDAY_SETUP_CODE%"=="0" echo \[FRIDAY\] NOTICE setup/);
  });

  it("waits for the Node.js update of the last setup before any node.exe starts (unverified on Windows)", () => {
    const wait = "call :friday_wait_upgrade";
    // before the gate (the first node.exe of a run) and before the Doctor pass of Part 2
    expect(cmd.indexOf(wait)).toBeGreaterThan(
      cmd.indexOf("where node >nul 2>nul || goto :friday_part1"),
    );
    expect(cmd.indexOf(wait)).toBeLessThan(
      cmd.indexOf('node "%CD%\\scripts\\build-gate.cjs"\r\nset "FRIDAY_GATE_CODE'),
    );
    const second = cmd.indexOf(wait, cmd.indexOf(wait) + 1);
    expect(second).toBeGreaterThan(cmd.indexOf(":friday_part2_only"));
    expect(second).toBeLessThan(cmd.indexOf('doctor.cjs" --once'));
    // the label waits in PowerShell for a live powershell pid of the lock, up to 15 minutes, only when the lock exists
    const label = cmd.slice(cmd.indexOf("\r\n:friday_wait_upgrade"));
    expect(label).toContain('if not exist "%TEMP%\\friday-running-tools-upgrade.lock" exit /b 0');
    expect(label).toContain("-match 'powershell'");
    // it waits while the lock exists AND its process lives, and gives up after 15 minutes (a lock left by a dead window never holds the build)
    expect(label).toContain(
      "Test-Path -LiteralPath (Join-Path $env:TEMP 'friday-running-tools-upgrade.lock')",
    );
    expect(label).toContain("Get-Process -Id $p -ErrorAction SilentlyContinue");
    expect(label).toContain("AddSeconds(900)");
    expect(label).not.toContain("Wait-Process");
    // a lock older than 15 minutes (a reboot, a closed window: its pid may now be another PowerShell) is never waited for
    expect(label).toContain(".LastWriteTime).TotalSeconds");
    expect(label).toContain("-match 'powershell' -and $age -lt 900");
    expect(label).toContain("$p -ne $PID");
  });

  it("names only files a failed build really leaves in the failure line", () => {
    const line = cmd.split(/\r?\n/).find((l) => l.includes("[FRIDAY] FAILED - exit code")) ?? "";
    expect(line).toContain("saved to runtime\\last-build-result.txt");
    expect(line).toContain("release\\BUILD-RESULT.txt too after a green build");
    expect(line).not.toContain("saved to release\\BUILD-RESULT.txt and");
  });

  it("stays ASCII with CRLF line ends", () => {
    const raw = fs.readFileSync(path.join(root, "scripts/build-windows.cmd"));
    for (const byte of raw) expect(byte).toBeLessThan(128);
    const text = raw.toString("latin1");
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });
});

describe("prepare-environment runs setup once and doctor once", () => {
  type Spawn = { kind: "setup" | "doctor" | "node"; script: string; args: string[] };
  function run(
    options: Record<string, unknown>,
    env: Record<string, string>,
    extra: {
      doctorFails?: string;
      setupStatus?: number;
      preRun?: boolean;
      platform?: string;
    } = {},
  ) {
    const spawns: Spawn[] = [];
    const logs: string[] = [];
    const order: string[] = [];
    if (extra.preRun) {
      runState.begin({ by: "build", runId: RUN_ID, root: home, env });
      runState.mark("setup", { state: "done", exit: 0 }, { root: home, runId: RUN_ID });
      runState.mark("doctor", { state: "done", mode: "once" }, { root: home, runId: RUN_ID });
    }
    const detail = pipeline.prepareEnvironment(options, "/repo", {
      env,
      platform: extra.platform ?? "win32",
      stateRoot: home,
      stamps: null,
      nodeModulesCurrent: () => true,
      log: (line: string) => logs.push(line),
      ensureToolchain: () => order.push("toolchain"),
      npmCi: () => order.push("npm ci"),
      printPlan: () => order.push("plan"),
      runSetup: (
        setupRoot: string,
        setupEnv: Record<string, string>,
        _run: unknown,
        say: (l: string) => void,
      ) => {
        spawns.push({ kind: "setup", script: "setup-windows.ps1", args: [] });
        order.push("setup");
        return pipeline.runSetupStep(
          setupRoot,
          setupEnv,
          () => ({ status: extra.setupStatus ?? 0 }),
          say,
        );
      },
      runNode: (script: string, args: string[]) => {
        const kind = script === "scripts/doctor.cjs" ? "doctor" : "node";
        spawns.push({ kind, script, args });
        order.push(args.length ? `${script} ${args.join(" ")}` : script);
        if (script === extra.doctorFails) throw new Error(`${script} failed (1)`);
        return { notice: false };
      },
    });
    return { spawns, logs, order, detail };
  }

  it("spawns no setup and no doctor when the run state shows both ran in parts 1 and 2", () => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: RUN_ID };
    const { spawns, logs, order } = run(local, env, { preRun: true });
    expect(spawns.filter((s) => s.kind === "setup")).toHaveLength(0);
    expect(spawns.filter((s) => s.kind === "doctor")).toHaveLength(0);
    expect(order).toEqual(["scripts/check-engines.cjs"]);
    expect(logs).toContain(
      "[FRIDAY] setup and doctor ran in parts 1 and 2 of this build; nothing repeats",
    );
    // The build is marked as running in the shared run state.
    expect(runState.ran("build", { root: home, runId: RUN_ID })).toMatchObject({
      state: "running",
    });
  });

  it("an npm build without the cmd runs exactly one setup then one doctor --once, before any phase", () => {
    const env: Record<string, string> = {};
    const { order, spawns } = run({ caller: "npm", offline: false }, env);
    expect(order).toEqual(["setup", "scripts/doctor.cjs --once", "scripts/check-engines.cjs"]);
    expect(spawns.filter((s) => s.kind === "setup")).toHaveLength(1);
    expect(spawns.filter((s) => s.kind === "doctor")).toHaveLength(1);
    // It began a run of its own and handed the id to the children.
    expect(env["FRIDAY_RUN_ID"]).toMatch(/^build-/);
    expect(env["FRIDAY_RUN_BY"]).toBe("build");
    expect(runState.ran("setup", { root: home, runId: env["FRIDAY_RUN_ID"] })).toBeTruthy();
    expect(runState.ran("doctor", { root: home, runId: env["FRIDAY_RUN_ID"] })).toBeTruthy();
  });

  it("a second call in the same run repeats nothing", () => {
    const env: Record<string, string> = {};
    run({ caller: "npm", offline: false }, env);
    const again = run({ caller: "npm", offline: false }, env);
    expect(again.order).toEqual(["scripts/check-engines.cjs"]);
  });

  it("the old re-implemented list is gone from the local path", () => {
    const { order } = run({ caller: "npm", offline: false }, {});
    for (const gone of [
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
      expect(order).not.toContain(gone);
    }
  });

  it("a doctor child that exits 1 is a NOTICE: nothing throws and the gate still runs", () => {
    const logs: string[] = [];
    let result: ReturnType<typeof run> | undefined;
    expect(() => {
      result = run({ caller: "npm", offline: false }, {}, { doctorFails: "scripts/doctor.cjs" });
    }).not.toThrow();
    logs.push(...(result?.logs ?? []));
    expect(result?.order).toContain("scripts/check-engines.cjs");
    const said = logs.join(" ").replace(/\s+/g, " ");
    expect(said).toMatch(/NOTICE Doctor could not finish/);
    expect(said).toContain("The build goes on");
  });

  it("a failed setup is a NOTICE and doctor still runs once", () => {
    const { order, logs } = run({ caller: "npm", offline: false }, {}, { setupStatus: 1 });
    expect(order).toEqual(["setup", "scripts/doctor.cjs --once", "scripts/check-engines.cjs"]);
    expect(logs.join(" ").replace(/\s+/g, " ")).toMatch(/NOTICE setup ended with exit code 1/);
  });

  it("Ctrl+C in setup (exit 130) stops the npm build too, any other code is a NOTICE", () => {
    const say: string[] = [];
    expect(() =>
      pipeline.runSetupStep(
        "/repo",
        {},
        () => ({ status: 130 }),
        (l: string) => say.push(l),
      ),
    ).toThrow(/130/);
    expect(say.join(" ")).not.toMatch(/NOTICE/);
    expect(
      pipeline.runSetupStep(
        "/repo",
        {},
        () => ({ status: 2 }),
        (l: string) => say.push(l),
      ),
    ).toBe(2);
    expect(say.join(" ")).toMatch(/NOTICE setup ended with exit code 2/);
  });

  it("the cmd's setup left no run-state record: a NOTICE, no second setup, one doctor, then the gate", () => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: RUN_ID, FRIDAY_RUN_BY: "build" };
    const { order, spawns, logs } = run(local, env);
    expect(spawns.filter((s) => s.kind === "setup")).toHaveLength(0);
    expect(order).toEqual(["scripts/doctor.cjs --once", "scripts/check-engines.cjs"]);
    expect(logs.join(" ").replace(/\s+/g, " ")).toMatch(/NOTICE setup left no record/);
  });

  it("Ctrl+C in doctor (exit 130) stops the build instead of becoming a notice", () => {
    const stop = () =>
      pipeline.runDoctorStep("/repo", {}, () => {
        throw new Error("scripts/doctor.cjs failed (130)");
      });
    expect(stop).toThrow(/130/);
  });

  it("hosted CI keeps the old commands in the old order and touches no run state", () => {
    for (const env of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
      const { order, spawns } = run(local, { ...env });
      expect(order).toEqual([
        "toolchain",
        "scripts/check-engines.cjs",
        "npm ci",
        "scripts/ensure-electron.cjs --quiet",
        "scripts/prefetch-toolkit.cjs --no-update",
        "scripts/setup-python.cjs",
        "scripts/init-runtime.cjs",
        "scripts/check-environment.cjs --fix --summary",
        "scripts/env-registry.cjs repair",
      ]);
      expect(spawns.some((s) => s.kind === "setup" || s.kind === "doctor")).toBe(false);
      expect(fs.existsSync(path.join(home, "runtime", "run-state.json"))).toBe(false);
    }
  });

  it("off Windows and for other callers the old branch runs, never the setup", () => {
    for (const [options, platform] of [
      [local, "linux"],
      [{ caller: "release", offline: false }, "win32"],
      [{ caller: "node", offline: false }, "win32"],
    ] as [Record<string, unknown>, string][]) {
      const { spawns, order } = run(options, {}, { platform });
      expect(spawns.some((s) => s.kind === "setup")).toBe(false);
      expect(order).toContain("scripts/init-runtime.cjs");
    }
  });

  it("the pipeline source has no stop line for a doctor leftover", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).not.toContain("Doctor found a blocker, so the build stops here");
    expect(source).toContain('"scripts/doctor.cjs", ["--once"]');
  });

  it("PHASE_COMMANDS names the new local path first and keeps the CI path", () => {
    const commands: string[] = pipeline.PHASE_COMMANDS["prepare-environment"];
    expect(commands[0]).toBe("scripts/setup-windows.ps1");
    expect(commands[1]).toBe("scripts/doctor.cjs --once");
    for (const kept of [
      "scripts/setup-windows.ps1 -ToolchainOnly",
      "scripts/check-engines.cjs",
      "scripts/setup-python.cjs",
      "scripts/init-runtime.cjs",
      "scripts/check-environment.cjs --fix --summary",
      "scripts/env-registry.cjs repair",
    ]) {
      expect(commands).toContain(kept);
    }
    expect(pipeline.PHASES).toHaveLength(13);
  });
});

describe("the FRIDAY BUILD READY table", () => {
  const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
  const names: string[] = pipeline.PHASES;
  const phases = [
    ...names.map((name) => ({
      name,
      status: name === "readiness" || name === "installer-smoke" ? "skipped" : "ok",
      detail:
        name === "stage-toolchain"
          ? "staged 14 packs (1.4 GB)"
          : name === "verify-artifacts"
            ? "artifacts verified: 87 checks passed, 2 skipped"
            : name === "readiness"
              ? "skipped: a local build stops at a verified, bootable installer"
              : "ok",
    })),
    {
      name: "placed",
      status: "ok",
      detail: "C:\\Users\\Owner\\FRIDAY\\installer\\installers\\1.2.5.8",
    },
  ];
  const ledger = {
    schema: 1,
    runId: RUN_ID,
    mode: "once",
    actions: {},
    rows: [
      {
        id: "ollama-running",
        name: "Ollama service",
        state: "STILL BROKEN",
        blocker: false,
        why: "it did not answer on port 11434 after 30 s",
        next: "start Ollama from the Start menu, then npm run doctor",
      },
      {
        id: "winget",
        name: "winget",
        state: "NEEDS YOU",
        blocker: false,
        why: "App Installer is missing",
        next: "Install App Installer: https://aka.ms/getwinget",
      },
      { id: "git", name: "Git", state: "FIXED", blocker: false, why: "installed", next: "" },
    ],
  };
  const files = {
    readdirSync: () => ["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"],
    statSync: () => ({ size: 412_300_000 }),
    existsSync: () => true,
  };
  const render = (columns: string, extra: Record<string, unknown> = {}) =>
    pipeline.readySummary(whole, { ok: true, phases, notices: [] }, root, files, {
      env: { FRIDAY_COLUMNS: columns, FRIDAY_RUN_ID: RUN_ID },
      ledger,
      hash: () => "ab12cd34ef56".padEnd(64, "0"),
      dirSize: () => 1_400_000_000,
      ...extra,
    }) as string[];

  it("opens with the ready headline and the three blocks", () => {
    const text = render("80").join("\n");
    expect(text).toContain("FRIDAY BUILD READY - ready to install");
    for (const heading of ["WHAT WAS BUILT", "CHECKS AND TESTS", "NOTICES LEFT"]) {
      expect(text).toContain(heading);
    }
    expect(text.indexOf("WHAT WAS BUILT")).toBeLessThan(text.indexOf("CHECKS AND TESTS"));
    expect(text.indexOf("CHECKS AND TESTS")).toBeLessThan(text.indexOf("NOTICES LEFT"));
  });

  it("lists the files with sizes through formatBytes and a short SHA-256", () => {
    const text = render("80").join("\n");
    expect(text).toContain(table.formatBytes(412_300_000));
    expect(text).toContain("412.3 MB");
    expect(text).toContain(table.formatBytes(1_400_000_000));
    expect(text).toContain("ab12cd34ef56");
    expect(text).not.toContain("ab12cd34ef560");
    expect(text).not.toMatch(/\(\d+ MB\)/);
    expect(text).toContain("FRIDAY-Setup-1.2.5.8.exe");
    expect(text).toContain("FRIDAY-Portable-1.2.5.8.exe");
    expect(text).toMatch(/SHA-256/);
  });

  it("counts the phases that ran (13 phases in the recipe, 2 not run) and the build's own check counts", () => {
    const text = render("80").join("\n").replace(/\s+/g, " ");
    expect(text).toMatch(/Phases passed 11 of 13 \(0 failed, 2 left to run on request\)/);
    // The two phases that never run in a local build are no row and no sentence: the table lists what ran.
    expect(text).not.toMatch(/SKIP|Install and chat check|Installer smoke test/);
    expect(text).not.toMatch(/not run in this build|optional/i);
    expect(text).toMatch(/87 passed/);
    expect(text).not.toMatch(/\(\d+ skipped/);
    // A step shows a human title, not the phase id.
    expect(text).not.toMatch(/\bprepare-environment\b/);
    expect(text).toContain("Installer and portable EXE");
  });

  it("lists every required STILL BROKEN row of this run with its NEXT under NOTICES LEFT, and a later item only under LATER", () => {
    const lines = render("80");
    const text = lines.join("\n");
    const start = lines.findIndex((line) => line.includes("NOTICES LEFT"));
    const laterAt = lines.findIndex((line) =>
      line.startsWith("LATER, IN FRIDAY > Install Manager"),
    );
    expect(start).toBeGreaterThan(-1);
    expect(laterAt).toBeGreaterThan(start);
    const block = lines.slice(start, laterAt).join(" ").replace(/\s+/g, " ");
    const laterBlock = lines.slice(laterAt).join(" ").replace(/\s+/g, " ");
    // A cell wraps over several lines, so each row's words are checked one by one.
    const required = ledger.rows.find((r) => r.id === "ollama-running")!;
    for (const field of [required.name, required.why, required.next]) {
      for (const word of field.split(/\s+/)) expect(block, word).toContain(word);
    }
    // The later item is named with its hint and carries no reason, no command and no failure word.
    expect(block).not.toContain("winget");
    expect(laterBlock).toContain("- winget");
    expect(laterBlock).not.toMatch(/App Installer|aka\.ms|NOTICE|FAILED|STILL BROKEN/);
    expect(text).not.toMatch(/NOTICES LEFT[\s\S]*\bGit\b[\s\S]*installed/);
    expect(text).toMatch(/1 item left to finish later/);
  });

  it("ignores a ledger of another run", () => {
    const lines = render("80", { ledger: { ...ledger, runId: "build-other0000000000" } });
    expect(lines.join("\n")).not.toContain("Ollama service");
  });

  it("a clean run says nothing is left", () => {
    const lines = render("80", { ledger: { ...ledger, rows: [] } });
    expect(lines.join("\n")).toContain("FRIDAY BUILD READY - ready to install");
    expect(lines.join("\n")).toMatch(/NOTICES LEFT[\s\S]*none/);
  });

  it("keeps every line inside the console at 60, 80 and 100 columns", () => {
    for (const columns of ["60", "80", "100"]) {
      const limit = table.lineWidth({ FRIDAY_COLUMNS: columns }, { columns: Number(columns) });
      const lines = render(columns);
      expect(lines.length).toBeGreaterThan(20);
      for (const line of lines) {
        expect(table.displayWidth(line), `${columns}: ${line}`).toBeLessThanOrEqual(limit);
      }
    }
  });

  it("a failed build still says FAILED, lists the failed step and never READY", () => {
    const text = pipeline
      .readySummary(
        whole,
        {
          ok: false,
          phases: [{ name: "package", status: "failed", detail: "electron-builder exited 1" }],
          notices: [],
        },
        root,
        files,
        { env: { FRIDAY_COLUMNS: "80", FRIDAY_RUN_ID: RUN_ID }, ledger },
      )
      .join("\n");
    expect(text).toContain("FRIDAY BUILD FAILED");
    expect(text).toContain("FAIL");
    expect(text).not.toContain("READY");
    expect(text).toContain("npm run doctor");
  });
});

describe("the build tells the run state when it ends", () => {
  it("marks build running at the start and done or failed at the end in main", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).toMatch(/mark\("build", \{ state: "running" \}/);
    expect(source).toMatch(/state: report\.ok \? "done" : "failed"/);
  });

  it("formats the staged size with formatBytes, never a raw byte count", () => {
    const source = read("scripts/build-pipeline.cjs");
    expect(source).not.toContain("(${result.sum} bytes)");
    // The packs AND the wheelhouse, through the one helper the command line run uses too; its size is formatBytes.
    expect(source).toContain("staged ${stage.stageSummary(result)}");
    const staging = read("scripts/stage-toolchain.cjs");
    const helper = staging.slice(staging.indexOf("function stageSummaryParts"));
    expect(helper).toMatch(/const size = formatBytes\(/);
    expect(helper.slice(0, helper.indexOf("\n}\n"))).not.toMatch(/ bytes\)/);
  });
});
