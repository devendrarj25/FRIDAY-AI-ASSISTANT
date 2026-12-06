// scripts\setup-windows.cmd starts the real setup on a PC that has no Node.js and no npm yet.
// Source-reading contract (Linux unit test; the real CMD run on Windows is unverified).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const bytes = fs.readFileSync(path.join(root, "scripts", "setup-windows.cmd"));
const text = bytes.toString("latin1");
const code = text
  .split("\r\n")
  .filter((line) => !/^\s*REM\b/i.test(line))
  .join("\n");

describe("scripts\\setup-windows.cmd", () => {
  it("is 7-bit ASCII with CRLF line ends", () => {
    expect([...bytes].every((b) => b < 128)).toBe(true);
    expect(text.split("\r\n").length).toBeGreaterThan(10);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("starts the one setup script with a process-only policy bypass and passes every switch through", () => {
    expect(code).toContain(
      'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" %*',
    );
    // the machine policy is never changed
    expect(code).not.toMatch(/Set-ExecutionPolicy/i);
  });

  it("needs neither node nor npm to start (the setup installs Node.js itself)", () => {
    expect(code).not.toMatch(/^\s*(npm|node|npx)\b/m);
    expect(code).not.toMatch(/\bwhere (node|npm)\b/);
  });

  it("puts a Node.js installed a moment ago on this window's PATH and keeps the exit code", () => {
    expect(code).toContain(
      'if exist "%ProgramFiles%\\nodejs\\node.exe" set "PATH=%ProgramFiles%\\nodejs;%PATH%"',
    );
    expect(code).toContain('set "FRIDAY_SETUP_CODE=%ERRORLEVEL%"');
    expect(code).toContain("exit /b %FRIDAY_SETUP_CODE%");
    expect(code).toContain(`if "%FRIDAY_SETUP_CODE%"=="130"`);
  });

  it("is the first command of INSTALL.md section 5.3 and stays the same setup as npm run setup", () => {
    const install = fs.readFileSync(path.join(root, "INSTALL.md"), "utf8");
    const at = install.indexOf("### 5.3 Run setup");
    expect(at).toBeGreaterThan(0);
    expect(install.slice(at, at + 1200)).toContain("scripts\\setup-windows.cmd");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["setup"]).toContain("scripts/setup-windows.ps1");
  });

  it("the background Node.js upgrade installs Node.js again when node.exe is gone afterwards", () => {
    const ps1 = fs.readFileSync(path.join(root, "scripts", "setup-windows.ps1"), "utf8");
    const at = ps1.indexOf("function Start-RunningToolUpgrades");
    const body = ps1.slice(at, ps1.indexOf("function Show-NodeAndNpmLatest"));
    const repair = body.indexOf("node.exe is missing after the upgrade");
    expect(repair).toBeGreaterThan(0);
    expect(body.indexOf("winget install --id OpenJS.NodeJS.LTS")).toBeGreaterThan(repair);
    // the repair runs before the result line reads which version answers
    expect(body.indexOf("Result 'Node.js'")).toBeGreaterThan(repair);
  });

  it("pauses only when Explorer started it (cmd /c in the command line), never on CI or with FRIDAY_NO_PAUSE", () => {
    const lines = code.split("\n");
    const pause = lines.findIndex((l) => /\|\s*find \/i "%~nx0" >nul && pause$/.test(l));
    expect(pause).toBeGreaterThan(-1);
    expect(lines[pause]).toContain('find /i "/c"');
    expect(lines[pause]).toContain("%CMDCMDLINE%");
    expect(lines.slice(0, pause)).toContain("if defined CI goto :friday_setup_leave");
    expect(lines.slice(0, pause)).toContain("if defined FRIDAY_NO_PAUSE goto :friday_setup_leave");
    // the exit code is read after the pause and the pause is not inside a one-line block
    expect(lines.indexOf("exit /b %FRIDAY_SETUP_CODE%")).toBeGreaterThan(pause);
    expect(lines[pause]).not.toMatch(/[()]/);
  });
});
