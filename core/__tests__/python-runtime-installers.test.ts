/**
 * The Python install path of scripts/python-runtime.cjs after the audit: an installer exit code is read the same way
 * whether Windows reports it signed or unsigned (0x8A150061 is 2316632161 in one and -1978335135 in the other), a
 * restart-needed code is a success, a python.org folder that holds no final Windows installer is never downloaded twice,
 * and every step of the install (venv, python.org installer, winget, curl) has a limit, so none can wait forever on a
 * hidden prompt or a dead line. Windows paths are source-pinned; the code table is run.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const source = readFileSync(path.join(root, "scripts/python-runtime.cjs"), "utf8");
const runtime = require_(path.join(root, "scripts/python-runtime.cjs")) as {
  isInstallerSuccess: (code: unknown) => boolean;
  needsRestart: (code: unknown) => boolean;
  folderHasInstaller: (html: string, version: string) => boolean;
  pickInstallable: (versions: string[], has: (v: string) => boolean) => string | null;
};

describe("installer exit codes, signed or unsigned", () => {
  it("0, 3010 (restart needed) and 1641 (restart started) are successes", () => {
    for (const code of [0, 3010, 1641]) expect(runtime.isInstallerSuccess(code)).toBe(true);
    expect(runtime.needsRestart(3010)).toBe(true);
    expect(runtime.needsRestart(1641)).toBe(true);
    expect(runtime.needsRestart(0)).toBe(false);
  });

  it("winget's already-installed (0x8A150061), no-update (0x8A15002B) and reboot-required (0x8A150109) read the same in both spellings", () => {
    const pairs: Array<[number, number]> = [
      [2316632161, -1978335135],
      [2316632107, -1978335189],
      [2316632329, -1978334967],
    ];
    for (const [unsigned, signed] of pairs) {
      expect(runtime.isInstallerSuccess(unsigned)).toBe(true);
      expect(runtime.isInstallerSuccess(signed)).toBe(true);
    }
    expect(runtime.needsRestart(2316632329)).toBe(true);
    expect(runtime.needsRestart(-1978334967)).toBe(true);
    expect(runtime.needsRestart(2316632161)).toBe(false);
  });

  it("python.org's 1638 (a newer version is installed) is a success; 1603, 1618, 1, null and text are not", () => {
    expect(runtime.isInstallerSuccess(1638)).toBe(true);
    for (const code of [1603, 1618, 1, 124, null, undefined, "x", Number.NaN]) {
      expect(runtime.isInstallerSuccess(code)).toBe(false);
    }
  });

  it("installPython reads the code through the table, not through its own signed list", () => {
    expect(source).not.toMatch(/\[0, 3010, 1638, -1978335189, -1978335135\]/);
    expect(source).toMatch(/isInstallerSuccess\(result\.status\)/);
  });
});

describe("a python.org version folder without a final Windows installer is skipped", () => {
  const folder = (names: string[]) => names.map((n) => `<a href="${n}">${n}</a>`).join("\n");

  it("needs python-<version>-amd64.exe, not a release candidate and not a source tarball", () => {
    expect(
      runtime.folderHasInstaller(
        folder(["python-3.12.10-amd64.exe", "Python-3.12.10.tgz"]),
        "3.12.10",
      ),
    ).toBe(true);
    expect(
      runtime.folderHasInstaller(
        folder(["Python-3.12.11.tgz", "Python-3.12.11.tar.xz"]),
        "3.12.11",
      ),
    ).toBe(false);
    expect(runtime.folderHasInstaller(folder(["python-3.14.0rc1-amd64.exe"]), "3.14.0")).toBe(
      false,
    );
    expect(runtime.folderHasInstaller("", "3.12.10")).toBe(false);
  });

  it("picks the newest version that has one, and asks no more than needed", () => {
    const asked: string[] = [];
    const has = (v: string) => {
      asked.push(v);
      return v === "3.13.9";
    };
    expect(runtime.pickInstallable(["3.12.15", "3.13.9", "3.14.1", "3.14.0"], has)).toBe("3.13.9");
    // newest first by version, so 3.14.1 and 3.14.0 are asked before 3.13.9; 3.12.15 never is
    expect(asked).toEqual(["3.14.1", "3.14.0", "3.13.9"]);
    expect(runtime.pickInstallable(["3.12.15"], () => false)).toBeNull();
    expect(runtime.pickInstallable([], () => true)).toBeNull();
  });

  it("latestOfficialVersion asks the folder before it names a version, with a network limit", () => {
    expect(source).toMatch(/pickInstallable\(/);
    expect(source).toContain("folderHasInstaller");
  });
});

describe("every step of the Python install has a limit", () => {
  const section = (from: string, to: string) =>
    source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

  it("python -m venv has a timeout", () => {
    expect(section("function ensureVenv", "const venvPython")).toMatch(/timeout:\s*[\w.*\s]+/);
  });

  it("the python.org installer runs under the step host with a hard limit that ends its whole tree", () => {
    const block = section("const officialInstaller", "const methods = [");
    expect(block).toContain("runLimited(");
    expect(block).toMatch(/15 \* 60_000/);
    const helper = section("function runLimited", "function wingetPython");
    expect(helper).toContain("withActivityCommand");
    expect(helper).toMatch(/idleMs: 0, hardMs/);
  });

  it("winget runs under the same limit, so a stopped winget answers 124 and 124 is never a success", () => {
    const block = section("function wingetPython", "/**\n * Install a compatible stable CPython");
    expect(block).toContain("runLimited(");
    expect(runtime.isInstallerSuccess(124)).toBe(false);
  });

  it("curl has --max-time and a speed floor, the node fetch and the index read have timeouts", () => {
    const curl = section('label: "curl.exe"', 'label: "PowerShell Invoke-WebRequest"');
    expect(curl).toContain('"--max-time"');
    expect(curl).toContain('"--speed-limit"');
    expect(curl).toContain('"--speed-time"');
    const index = section("function fetchPythonOrgPage", "function latestOfficialVersion");
    expect(index).toMatch(/setTimeout|timeout/);
  });

  it("PowerShell Invoke-WebRequest names -TimeoutSec", () => {
    expect(source).toMatch(/Invoke-WebRequest[^`]*-TimeoutSec/);
  });
});
