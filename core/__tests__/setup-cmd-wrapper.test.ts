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

  it("is the way back from \"'npm' is not recognized\": it names scripts\\update-node.cmd and finds the per-user Node.js", () => {
    expect(text).toContain("'npm' is not recognized");
    expect(text).toContain("scripts\\update-node.cmd");
    expect(code).toContain(
      'if exist "%LOCALAPPDATA%\\Programs\\nodejs\\node.exe" set "PATH=%LOCALAPPDATA%\\Programs\\nodejs;%PATH%"',
    );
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

  it("the Node.js upgrade puts a working Node.js back when node.exe is gone afterwards, in a fixed order", () => {
    const ps1 = fs.readFileSync(path.join(root, "scripts", "setup-windows.ps1"), "utf8");
    const at = ps1.indexOf("function Invoke-NodeUpgrade(");
    const body = ps1.slice(at, ps1.indexOf("function Invoke-NpmUpgrade"));
    const ladder = [
      "Node.js does not answer",
      "Restore-NodeSnapshot $snapshot $folder",
      "installing the same checked Node.js release again",
      "Install-NodePerUserZip $to",
      "$result.Phase = 'failed'",
    ].map((part) => body.indexOf(part));
    expect(ladder.every((i) => i > 0)).toBe(true);
    expect([...ladder].sort((a, b) => a - b)).toEqual(ladder);
    // nothing in the upgrade path removes the installed Node.js first
    expect(body).not.toMatch(/winget (upgrade|uninstall)/);
    expect(body).not.toMatch(/msiexec[^\r\n]*\/x\b/);
  });

  it("never waits for a key: a double-clicked start is relaunched in a window that stays open (cmd /k)", () => {
    expect(code).not.toMatch(/\bpause\b/i);
    const lines = code.split("\n");
    const relaunch = lines.findIndex((l) =>
      /^start "FRIDAY setup" cmd \/k call "%~f0" %\*$/.test(l),
    );
    expect(relaunch).toBeGreaterThan(-1);
    const guard = lines.findIndex((l) =>
      /^echo %CMDCMDLINE% \| find \/i "\/c" \| find \/i "%~nx0" >nul \|\| goto :/.test(l),
    );
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(relaunch);
    // not on a second start, not on CI, not with FRIDAY_NO_PAUSE
    for (const name of ["FRIDAY_RELAUNCHED", "CI", "FRIDAY_NO_PAUSE", "npm_lifecycle_event"]) {
      const at = lines.findIndex((l) => l.startsWith(`if defined ${name} goto :`));
      expect(at, name).toBeGreaterThan(-1);
      expect(at).toBeLessThan(relaunch);
    }
    expect(lines[relaunch - 1]).toBe('set "FRIDAY_RELAUNCHED=1"');
    expect(lines[relaunch + 1]).toBe("exit /b 0");
    // every exit path comes after the relaunch, and the exit code is still returned
    expect(lines.findIndex((l) => l.includes("exit /b 1"))).toBeGreaterThan(relaunch);
    expect(lines).toContain("exit /b %FRIDAY_SETUP_CODE%");
  });
});
