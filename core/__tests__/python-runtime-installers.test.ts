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

describe("only the x64 Windows Python is used, the build python-fit judges", () => {
  type Probe = (
    exe: string,
    prefix: string[],
    opts: {
      run: (exe: string, args: string[]) => { status: number; stdout: string };
      existsFile: (file: string) => boolean;
      host: string;
      skipped?: (item: Record<string, string>) => void;
    },
  ) => { executable: string; version: string } | null;
  const rt = runtime as unknown as {
    probe: Probe;
    platformFits: (platform: string, host?: string) => boolean;
    skippedPythonLine: (item: Record<string, string>, opts?: { named?: boolean }) => string;
    interpreterRuns: (
      exe: string,
      opts: {
        spawn: (exe: string, args: string[]) => object;
        log: (line: string) => void;
        host: string;
      },
    ) => boolean;
    WINDOWS_PYTHON_PLATFORM: string;
  };
  const fit = require_(path.join(root, "scripts/python-fit.cjs")) as { PLATFORM: string };
  const exe = "C:\\Python313\\python.exe";
  const answer = (platform: string) => () => ({
    status: 0,
    stdout: `${exe}\r\n3.13.5\r\n${platform}\r\n`,
  });
  const ask = (platform: string, host = "win32") => {
    const skipped: Array<Record<string, string>> = [];
    const hit = rt.probe(exe, [], {
      run: answer(platform),
      existsFile: () => true,
      host,
      skipped: (item) => skipped.push(item),
    });
    return { hit, skipped };
  };

  it("the accepted platform is the sysconfig spelling of python-fit's wheel platform", () => {
    expect(rt.WINDOWS_PYTHON_PLATFORM).toBe(fit.PLATFORM.replace("_", "-"));
  });

  it("probe keeps a win-amd64 Python and passes over a 32-bit or ARM64 one, naming it once", () => {
    expect(ask("win-amd64").hit?.version).toBe("3.13.5");
    expect(ask("win-amd64").skipped).toEqual([]);
    for (const platform of ["win32", "win-arm64"]) {
      const { hit, skipped } = ask(platform);
      expect(hit).toBeNull();
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toMatchObject({ executable: exe, version: "3.13.5", platform });
    }
    // An answer without a platform line (an interpreter that could not say) is not taken on Windows either.
    expect(
      rt.probe(exe, [], {
        run: () => ({ status: 0, stdout: `${exe}\n3.13.5\n` }),
        existsFile: () => true,
        host: "win32",
      }),
    ).toBeNull();
  });

  it("off Windows the platform does not decide", () => {
    expect(ask("linux-x86_64", "linux").hit?.version).toBe("3.13.5");
    expect(ask("linux-aarch64", "linux").hit?.version).toBe("3.13.5");
    expect(rt.platformFits("macosx-14.0-arm64", "darwin")).toBe(true);
    expect(rt.platformFits("WIN-AMD64", "win32")).toBe(true);
    expect(rt.platformFits("win32", "win32")).toBe(false);
  });

  it("the skip line says what was passed over and why, and names FRIDAY_PYTHON when the owner chose it", () => {
    const item = { executable: exe, version: "3.13.5", platform: "win32" };
    expect(rt.skippedPythonLine(item)).toBe(
      `32-bit Python 3.13.5 at ${exe} is not used; FRIDAY needs the x64 build`,
    );
    expect(rt.skippedPythonLine({ ...item, platform: "win-arm64" }, { named: true })).toBe(
      `FRIDAY_PYTHON names ${exe} (ARM64 Python 3.13.5); it is not used: FRIDAY needs the x64 build`,
    );
  });

  it("discovery prints the skip lines only in setup (the registry reads stdout)", () => {
    const block = source.slice(
      source.indexOf("function discoverPython"),
      source.indexOf(
        "// ------------------------------------------------------------------ install",
      ),
    );
    expect(block).toContain("skipped:");
    expect(block.indexOf("if (!wheelCheck) return chosen;")).toBeLessThan(
      block.indexOf("skippedPythonLine("),
    );
  });

  it("a venv on a 32-bit or ARM64 Python counts as not usable on Windows, so setup sets it aside", () => {
    const seen: string[][] = [];
    const spawn = (status: number) => (_exe: string, args: string[]) => {
      seen.push(args);
      return { status };
    };
    const log = () => {};
    expect(rt.interpreterRuns("python", { spawn: spawn(86), log, host: "win32" })).toBe(false);
    expect(rt.interpreterRuns("python", { spawn: spawn(0), log, host: "win32" })).toBe(true);
    expect(seen[0]![1]).toContain("sysconfig.get_platform()");
    expect(seen[0]![1]).toContain("'win-amd64'");
    rt.interpreterRuns("python", { spawn: spawn(0), log, host: "linux" });
    expect(seen[2]![1]).toMatch(
      /^import sys;sys\.exit\(87 if sys\.version_info\[:3\]<\(\d+,\d+,\d+\) else 0\)$/,
    );
    // a venv below the floor exits 87 on every host: not usable, so it is set aside
    expect(seen[0]![1]).toContain("87 if sys.version_info[:3]<(");
    expect(rt.interpreterRuns("python", { spawn: spawn(87), log, host: "win32" })).toBe(false);
  });

  it("winget is asked for the x64 build", () => {
    const block = source.slice(
      source.indexOf("function wingetPython"),
      source.indexOf("/**\n * Install a compatible stable CPython"),
    );
    expect(block).toMatch(/"--architecture",\s*"x64"/);
  });
});

describe("setup-windows.ps1 asks winget for the x64 Python too", () => {
  const ps1 = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
  const winget = ps1.slice(
    ps1.indexOf("function Install-WingetPackage"),
    ps1.indexOf("\nfunction ", ps1.indexOf("function Install-WingetPackage") + 10),
  );

  it("Install-WingetPackage takes an optional, checked -Architecture and passes it to winget", () => {
    expect(winget).toContain("[string]$Architecture = ''");
    expect(winget).toContain(
      "if ($Architecture -match '^(x64|x86|arm64)$') { $installArgs += @('--architecture', $Architecture) }",
    );
  });

  it("every winget Python method asks for x64, and the python.org fallback downloads the amd64 installer", () => {
    expect(ps1).toContain(`[scriptblock]::Create("Install-WingetPackage '$wingetId' '' 'x64'")`);
    expect(ps1).not.toMatch(/Install-WingetPackage '\$wingetId'"\)/);
    expect(ps1).toMatch(/-amd64\.exe/);
  });
});
