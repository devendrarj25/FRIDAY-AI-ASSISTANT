/**
 * Source pins for the installer helper scripts: the pip bootstrap is never run unless it is the file the build
 * recorded (its digest, size and address come from resources/toolchain/toolchain-packs.json, never from this script or
 * from config), and the Python installer must carry a Valid signature from exactly the Python Software Foundation.
 * No network, no Windows.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const repair = read("installer/build/repair-runtime.ps1");
const python = read("installer/build/install-python.ps1");
const manifest = JSON.parse(read("config/toolchain-manifest.json")) as {
  packs: { id: string; sourceRow: string; url?: string; sha256?: string; bytes?: number }[];
};
const getPip = manifest.packs.find((pack) => pack.id === "get-pip");

describe("repair-runtime get-pip record", () => {
  it("keeps no get-pip digest, size or address in the manifest or in the script; the build's record holds them", () => {
    expect(getPip).toBeTruthy();
    expect(getPip?.sourceRow).toBe("FRIDAY pip bootstrap");
    expect(getPip?.sha256).toBeUndefined();
    expect(getPip?.bytes).toBeUndefined();
    expect(getPip?.url).toBeUndefined();
    expect(repair).not.toMatch(/[0-9a-f]{64}/i);
    expect(repair).not.toMatch(/\/get-pip\/[0-9a-f]{40}\//);
    expect(repair).toContain(
      "$packRecordFile = Join-Path $InstallDir 'resources\\toolchain\\toolchain-packs.json'",
    );
    expect(repair).toContain("$packRecord.packs.'get-pip'");
    expect(repair).toContain("$getPipSha256 = ''");
    expect(repair).toContain("$getPipBytes = 0");
  });

  it("reads the same fields the build writes into the record", () => {
    const stager = read("scripts/stage-toolchain.cjs");
    for (const field of ["sha256: row.sha256", "bytes: row.bytes", "url: row.url"])
      expect(stager).toContain(field);
    for (const field of ["$getPipEntry.sha256", "$getPipEntry.bytes", "$getPipEntry.url"])
      expect(repair).toContain(field);
  });

  it("runs no get-pip at all when there is no record to verify it against", () => {
    const fn = repair.slice(repair.indexOf("function Test-GetPipPin"));
    expect(fn.indexOf("if (-not $getPipSha256) { return $false }")).toBeGreaterThan(-1);
    expect(fn.indexOf("if (-not $getPipSha256) { return $false }")).toBeLessThan(
      fn.indexOf("Get-FileHash"),
    );
  });

  it("prefers the shipped file and verifies size and SHA-256 before running any get-pip", () => {
    // the pack of kind "file" is the pinned get-pip.py itself (electron/runtime-layout.cjs), shipped as pack.bin
    expect(repair).toContain("resources\\toolchain\\get-pip\\pack.bin");
    expect(repair).not.toContain("resources\\toolchain\\get-pip\\get-pip.py");
    expect(repair).toContain("function Test-GetPipPin");
    expect(repair).toContain("Get-FileHash -LiteralPath $file -Algorithm SHA256");
    const fn = repair.slice(repair.indexOf("function Install-Pip"));
    const run = fn.indexOf("& $venvPython $file");
    expect(run).toBeGreaterThan(-1);
    expect(fn.lastIndexOf("Test-GetPipPin", run)).toBeGreaterThan(-1);
  });

  it("drops the moving main URL and bootstrap.pypa.io", () => {
    expect(repair).not.toContain("/pypa/get-pip/main/");
    expect(repair).not.toContain("bootstrap.pypa.io");
  });
});

describe("install-python fallback", () => {
  it("falls back to the interpreter the build recorded, then the floor, and names no other version", () => {
    expect(python).toContain("function Recorded-PythonVersion");
    expect(python).toContain("resources\\toolchain\\toolchain-packs.json");
    expect(python).toContain("foreach ($fallback in @((Recorded-PythonVersion), $Floor))");
    expect(python).not.toContain('"3.13.7"');
    expect(python).not.toMatch(/foreach \(\$fallback in @\("\d/);
  });
});

describe("install-python publisher and temp file", () => {
  it("requires a Valid signature whose signer is exactly the Python Software Foundation", () => {
    expect(python).toContain("GetNameInfo('SimpleName', $false)");
    expect(python).toContain("-ceq 'Python Software Foundation'");
    expect(python).not.toContain("-match 'Python Software Foundation'");
    expect(python).toContain("$signature.Status -eq 'Valid'");
  });

  it("downloads into a unique per-run folder, not a predictable temp name", () => {
    expect(python).not.toContain('Join-Path $env:TEMP "friday-python-$version-$arch.exe"');
    expect(python).toContain("[guid]::NewGuid().ToString('N')");
    expect(python).toContain("Remove-Item -LiteralPath $runDir -Recurse -Force");
  });
});

describe("helper scripts stay 7-bit ASCII with CRLF", () => {
  for (const file of ["installer/build/repair-runtime.ps1", "installer/build/install-python.ps1"]) {
    it(file, () => {
      const text = read(file);
      expect(/[^\x00-\x7f]/.test(text)).toBe(false);
      expect(text.split("\n").length - 1).toBe(text.split("\r\n").length - 1);
    });
  }
});

describe("the interpreter path file is UTF-8 without a BOM", () => {
  it("never writes the path with -Encoding ASCII and reads it back as UTF-8", () => {
    expect(python).not.toMatch(/\$OutFile[^\r\n]*-Encoding ASCII/);
    expect(python).not.toMatch(/Set-Content[^\r\n]*-Encoding ASCII/);
    expect(python.match(/Write-PathFile \$OutFile/g)?.length).toBe(4);
    expect(python).toContain("New-Object Text.UTF8Encoding($false)");
    expect(repair).toContain("Read-PathFile $pythonPathFile");
    expect(repair).not.toMatch(/Get-Content -LiteralPath \$pythonPathFile/);
  });

  function findPwsh(): string | null {
    if (process.env["FRIDAY_PWSH"] && existsSync(process.env["FRIDAY_PWSH"]))
      return process.env["FRIDAY_PWSH"];
    if (hasCommand("pwsh")) return "pwsh";
    const prefix = process.env["FRIDAY_PWSH_PREFIX"];
    if (prefix && existsSync(prefix)) {
      for (const version of readdirSync(prefix)) {
        const exe = path.join(prefix, version, "pwsh");
        if (existsSync(exe)) return exe;
      }
    }
    return null;
  }
  const pwsh = findPwsh();
  const fnText = (source: string, name: string) =>
    source.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}\\r?$`, "m"))?.[0] ?? "";

  it.skipIf(pwsh === null)(
    "reads the get-pip digest, size and address from a record, and nothing without one",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-getpip-record-"));
      try {
        mkdirSync(path.join(dir, "resources", "toolchain"), { recursive: true });
        const digest = "ab".repeat(32).toUpperCase();
        writeFileSync(
          path.join(dir, "resources", "toolchain", "toolchain-packs.json"),
          JSON.stringify({
            schema: 1,
            packs: {
              "get-pip": {
                version: "x",
                sha256: digest,
                bytes: 2234489,
                url: "https://raw.githubusercontent.com/pypa/get-pip/x/public/get-pip.py",
              },
            },
          }),
        );
        const start = repair.indexOf("$packRecordFile = ");
        const block = repair.slice(start, repair.indexOf("function Test-GetPipPin"));
        const script = `$InstallDir = $env:FRIDAY_T_DIR\n${block}\n"$getPipSha256|$getPipBytes|$($getPipUrls.Count)"`;
        const run = (installDir: string) =>
          spawnSync(pwsh as string, ["-NoProfile", "-NonInteractive", "-Command", script], {
            encoding: "utf8",
            env: { ...process.env, FRIDAY_T_DIR: installDir },
          }).stdout.trim();
        expect(run(dir)).toBe(`${"ab".repeat(32)}|2234489|1`);
        expect(run(path.join(dir, "elsewhere"))).toBe("|0|0");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(pwsh === null)(
    "round-trips a Hindi profile path through the write and read helpers",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "friday-pathfile-"));
      try {
        const hindi = "C:\\Users\u0930\u093e\u092e\\AppData\\Local\\Programs\\Python\\python.exe";
        const file = path.join(dir, "path.txt");
        const script =
          `${fnText(python, "Write-PathFile")}\n${fnText(repair, "Read-PathFile")}\n` +
          `$p = $env:FRIDAY_T_PATH; Write-PathFile $env:FRIDAY_T_FILE $p; ` +
          `if ((Read-PathFile $env:FRIDAY_T_FILE) -ceq $p) { 'ROUNDTRIP' } else { 'DIFFERENT' }`;
        const run = spawnSync(
          pwsh as string,
          ["-NoProfile", "-NonInteractive", "-Command", script],
          {
            encoding: "utf8",
            env: { ...process.env, FRIDAY_T_PATH: hindi, FRIDAY_T_FILE: file },
          },
        );
        expect(run.stdout).toContain("ROUNDTRIP");
        const bytes = readFileSync(file);
        expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
        expect(bytes.toString("utf8")).toBe(hindi);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
