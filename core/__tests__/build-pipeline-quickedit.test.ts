/**
 * A click inside a Windows console turns on text selection (QuickEdit) and freezes the program that is printing until a key
 * is pressed. `npm run setup` switches it off for its own run (scripts/setup-windows.ps1); `scripts\build-windows.cmd` and
 * `npm run doctor` do the same through the script's `-QuickEdit off` and `-QuickEdit restore` switches, best effort: a
 * failure to change the console never stops the build or Doctor. Doctor run by setup or the build leaves the console alone
 * (the command that started it owns the mode and puts it back). No console, no PowerShell: everything is injected.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
type Spawn = (
  cmd: string,
  args: string[],
  options: Record<string, unknown>,
) => { status: number | null; error?: Error };
const doctor = require(path.join(ROOT, "scripts/doctor.cjs")) as {
  quickEditConsole: (
    mode: "off" | "restore",
    deps?: { platform?: string; env?: Record<string, string>; spawn?: Spawn; root?: string },
  ) => boolean;
};
const cmdPath = path.join(ROOT, "scripts/build-windows.cmd");
const cmd = fs.readFileSync(cmdPath, "utf8");

function recorder(result: { status: number | null; error?: Error } = { status: 0 }) {
  const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
  const spawn: Spawn = (command, args, options) => {
    calls.push({ cmd: command, args, options });
    return result;
  };
  return { calls, spawn };
}

describe("Doctor switches QuickEdit off for its own run and restores it", () => {
  it("calls setup-windows.ps1 with -QuickEdit off and restore on Windows", () => {
    for (const mode of ["off", "restore"] as const) {
      const { calls, spawn } = recorder();
      expect(
        doctor.quickEditConsole(mode, { platform: "win32", env: {}, spawn, root: "C:\\f" }),
      ).toBe(true);
      const call = calls[0];
      expect(call?.cmd).toMatch(/powershell(\.exe)?$/i);
      expect(call?.args).toEqual([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join("C:\\f", "scripts", "setup-windows.ps1"),
        "-QuickEdit",
        mode,
      ]);
      // it must change THIS console: no hidden window (a new hidden console would be the one changed) and no pipes
      expect(call?.options["windowsHide"]).not.toBe(true);
      expect(call?.options["stdio"]).toBe("ignore");
      expect(call?.options["timeout"]).toBeGreaterThan(0);
    }
  });

  it("does nothing off Windows, and nothing when setup or the build started Doctor", () => {
    const off = recorder();
    expect(doctor.quickEditConsole("off", { platform: "linux", env: {}, spawn: off.spawn })).toBe(
      false,
    );
    expect(off.calls).toEqual([]);
    for (const env of [
      { FRIDAY_RUN_BY: "build" },
      { FRIDAY_RUN_BY: "setup" },
      { FRIDAY_SUMMARY_OWNER: "build" },
    ]) {
      const inner = recorder();
      expect(doctor.quickEditConsole("off", { platform: "win32", env, spawn: inner.spawn })).toBe(
        false,
      );
      expect(inner.calls, JSON.stringify(env)).toEqual([]);
    }
  });

  it("is best effort: a failing, missing or throwing PowerShell never stops Doctor", () => {
    const failing = recorder({ status: 1 });
    expect(() =>
      doctor.quickEditConsole("off", { platform: "win32", env: {}, spawn: failing.spawn }),
    ).not.toThrow();
    const broken = recorder({ status: null, error: new Error("spawn powershell ENOENT") });
    expect(() =>
      doctor.quickEditConsole("restore", { platform: "win32", env: {}, spawn: broken.spawn }),
    ).not.toThrow();
    const throwing: Spawn = () => {
      throw new Error("boom");
    };
    expect(() =>
      doctor.quickEditConsole("off", { platform: "win32", env: {}, spawn: throwing }),
    ).not.toThrow();
  });

  it("wraps the run: off before the first step, restore in the finally block", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/doctor.cjs"), "utf8");
    const main = source.slice(source.indexOf("if (require.main === module) {\n  // exitCode"));
    const off = main.indexOf('quickEditConsole("off")');
    const run = main.indexOf("runCommand(process.argv");
    const restore = main.indexOf('quickEditConsole("restore")');
    expect(off).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(off);
    expect(restore).toBeGreaterThan(run);
    expect(main.slice(main.indexOf("finally"))).toContain('quickEditConsole("restore")');
  });
});

describe("build-windows.cmd switches QuickEdit off for the build and restores it", () => {
  const SWITCH =
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -QuickEdit';

  it("turns it off before the pipeline and restores it after, hiding the output", () => {
    const off = cmd.indexOf(`${SWITCH} off`);
    const pipeline = cmd.indexOf('node "%CD%\\scripts\\build-pipeline.cjs"');
    const restore = cmd.indexOf(`${SWITCH} restore`);
    expect(off, "off switch").toBeGreaterThan(-1);
    expect(pipeline).toBeGreaterThan(off);
    expect(restore, "restore switch").toBeGreaterThan(pipeline);
    for (const line of cmd.split(/\r?\n/).filter((l) => l.includes("-QuickEdit"))) {
      expect(line, line).toMatch(/>nul 2>nul/);
    }
  });

  it("restores the console on every way out, and a failed switch never stops the build", () => {
    // the relaunch of a double-clicked start leaves before anything was switched: only exits after the switch matter
    const all = cmd.split(/\r?\n/);
    const switched = all.findIndex((line) => line.includes("-QuickEdit off"));
    const exits = all.filter((line, at) => at > switched && /\bexit \/b\b/.test(line));
    expect(switched).toBeGreaterThan(-1);
    for (const line of exits) {
      // an exit that follows the switch has to put the console back first (a subroutine call or the switch itself)
      if (line.includes("%FRIDAY_BUILD_CODE%") || line.includes("could not be opened")) continue;
      // the wait for the Node.js update is a subroutine (called, never a way out of the build): it returns to its caller
      if (line.includes("friday-running-tools-upgrade.lock") || line.trim() === "exit /b 0")
        continue;
      expect(line, line).toMatch(/quickedit/i);
    }
    // the switch is not followed by an errorlevel test, so a failure cannot stop the build
    const afterOff = cmd.slice(cmd.indexOf(`${SWITCH} off`)).split(/\r?\n/)[1] ?? "";
    expect(afterOff).not.toMatch(/errorlevel/i);
  });

  it("stays a plain CMD file: CRLF, 7-bit ASCII, no PowerShell-only syntax outside the one call", () => {
    const raw = fs.readFileSync(cmdPath);
    expect(raw.includes(Buffer.from("\r\n"))).toBe(true);
    expect(raw.toString("latin1").replace(/\r\n/g, "")).not.toMatch(/\n/);
    for (const byte of raw) expect(byte).toBeLessThan(128);
    const rest = cmd
      .split(/\r?\n/)
      .filter((line) => !line.includes("powershell") && !/^\s*REM\b/i.test(line))
      .join("\n");
    expect(rest).not.toMatch(/\$[A-Za-z_]|\[Environment\]|-eq |\bForEach-Object\b/);
  });
});
