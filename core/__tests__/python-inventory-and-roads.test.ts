/**
 * Every Python FRIDAY needs: the roads that install one (python.org installer with a check, winget, uv into FRIDAY's own
 * folder), the inventory of series, patch, path and users, and its record in the setup ledger. Fake folders, fake exec: no
 * network, no date, no Windows (unverified on Windows).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "friday-py-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Runtime = {
  spdxSha256: (text: string, name: string) => string;
  verifyOfficialInstaller: (
    url: string,
    file: string,
    deps: Record<string, unknown>,
  ) => { ok: boolean; how?: string; reason?: string };
  fridayOwnedPythons: (dir: string, deps?: Record<string, unknown>) => string[];
  uvPythonEnv: (dir: string, env?: Record<string, string>) => Record<string, string>;
  pythonInventory: (o: Record<string, unknown>) => Array<{
    series: string;
    patch: string;
    path: string;
    usedBy: string[];
    source: string;
  }>;
  pythonInventoryLines: (rows: unknown[], o?: Record<string, unknown>) => string[];
  recordPythonInventory: (o: Record<string, unknown>) => number;
  pyvenvVersion: (t: string) => string;
};
const runtime = require_("../../scripts/python-runtime.cjs") as Runtime;
const H = "a".repeat(64);

describe("the python.org installer is checked before it runs", () => {
  const sbom = JSON.stringify({
    files: [
      {
        fileName: "python-3.14.10-amd64.exe",
        checksums: [{ algorithm: "SHA256", checksumValue: H }],
      },
    ],
  });
  it("reads the SHA-256 python.org's own list gives for the file name", () => {
    expect(runtime.spdxSha256(sbom, "python-3.14.10-amd64.exe")).toBe(H);
    expect(runtime.spdxSha256(sbom, "other.exe")).toBe("");
    expect(runtime.spdxSha256("not json", "x")).toBe("");
  });

  it("accepts a match, refuses a mismatch, and falls back to the signature only when no list exists", () => {
    const file = "/tmp/python-3.14.10-amd64.exe";
    const url = "https://www.python.org/ftp/python/3.14.10/python-3.14.10-amd64.exe";
    const base = { page: () => sbom, signature: () => null };
    expect(runtime.verifyOfficialInstaller(url, file, { ...base, hash: () => H }).ok).toBe(true);
    const bad = runtime.verifyOfficialInstaller(url, file, { ...base, hash: () => "b".repeat(64) });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/not the one python\.org lists/);
    const noList = { page: () => "", hash: () => H };
    expect(
      runtime.verifyOfficialInstaller(url, file, {
        ...noList,
        signature: () => ({ status: "Valid", subject: "CN=Python Software Foundation, O=PSF" }),
      }).ok,
    ).toBe(true);
    expect(
      runtime.verifyOfficialInstaller(url, file, {
        ...noList,
        signature: () => ({ status: "NotSigned", subject: "" }),
      }).ok,
    ).toBe(false);
    expect(
      runtime.verifyOfficialInstaller(url, file, { ...noList, signature: () => null }).ok,
    ).toBe(false);
  });

  it("the installer chain checks the file, then tries winget, then uv into FRIDAY's own folder", () => {
    const text = read("scripts/python-runtime.cjs");
    const run = text.slice(text.indexOf("const download = downloadOfficialFile(url, file);"));
    expect(run.indexOf("verifyOfficialInstaller(url, file)")).toBeGreaterThan(-1);
    expect(run.indexOf("verifyOfficialInstaller(url, file)")).toBeLessThan(run.indexOf('"/quiet"'));
    const methods = text.slice(text.indexOf("const methods = ["));
    expect(methods.indexOf("officialInstaller(version)")).toBeLessThan(
      methods.indexOf("wingetIds"),
    );
    expect(methods.indexOf("wingetIds")).toBeLessThan(methods.indexOf("uvPython("));
    expect(text).toContain("env: uvPythonEnv(uvPythonDir())");
    // uv neither registers that copy in the Windows registry nor puts a starter outside the FRIDAY folder.
    expect(runtime.uvPythonEnv("X", { KEEP: "1" })).toEqual({
      KEEP: "1",
      UV_PYTHON_INSTALL_DIR: "X",
      UV_PYTHON_INSTALL_REGISTRY: "0",
      UV_PYTHON_INSTALL_BIN: "0",
    });
  });
});

describe("the Pythons FRIDAY installed itself are found and listed", () => {
  const exeName = process.platform === "win32" ? "python.exe" : path.join("bin", "python3");
  const build = () => {
    const base = temp();
    const runtimeDir = path.join(base, "runtime");
    const uv = path.join(runtimeDir, "python-uv", "cpython-3.13.9-windows-x86_64-none");
    mkdirSync(path.dirname(path.join(uv, exeName)), { recursive: true });
    writeFileSync(path.join(uv, exeName), "");
    const own = path.join(runtimeDir, "FRIDAY_Python314", "python");
    mkdirSync(own, { recursive: true });
    writeFileSync(path.join(own, "python.exe"), "");
    const venv = path.join(runtimeDir, ".venv");
    mkdirSync(venv, { recursive: true });
    writeFileSync(
      path.join(venv, "pyvenv.cfg"),
      `home = ${own}\nversion = 3.14.10\nimplementation = CPython\n`,
    );
    for (const [name, version] of [
      ["friday-train-brain", "3.14.10"],
      ["friday-train-voice", "3.13.9"],
      ["friday-train-memory", "3.13.9"],
    ] as const) {
      const dir = path.join(base, "training", "envs", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, "friday-env.json"),
        JSON.stringify({ python: { version, path: path.join(dir, "Scripts", "python.exe") } }),
      );
    }
    return { base, runtimeDir, venv };
  };

  it("lists the uv copy and the standalone copy under <runtime>, newest first", () => {
    const { runtimeDir } = build();
    const found = runtime.fridayOwnedPythons(runtimeDir);
    expect(found.some((f) => f.includes("python-uv") && f.includes("3.13.9"))).toBe(true);
    expect(found.some((f) => f.includes("FRIDAY_Python314"))).toBe(true);
    expect(runtime.fridayOwnedPythons(path.join(runtimeDir, "nowhere"))).toEqual([]);
  });

  it("one row per series with patch, path, source and every user of it", () => {
    const { base, runtimeDir, venv } = build();
    const rows = runtime.pythonInventory({
      base,
      runtimeDir,
      venv,
      probeVersion: () => "3.14.10",
    });
    expect(rows.map((r) => r.series)).toEqual(["3.14", "3.13"]);
    const r314 = rows[0]!;
    expect(r314.patch).toBe("3.14.10");
    expect(r314.usedBy).toEqual(expect.arrayContaining(["kernel (AI service)", "training brain"]));
    expect(r314.source).toBe("FRIDAY standalone");
    const r313 = rows[1]!;
    expect(r313.patch).toBe("3.13.9");
    expect(r313.usedBy).toEqual(expect.arrayContaining(["training voice", "training memory"]));
    expect(r313.source).toBe("uv (python-build-standalone)");
    const lines = runtime.pythonInventoryLines(rows, { width: 100 }).join("\n");
    expect(lines).toContain("Python on this PC");
    expect(lines).toMatch(/PYTHON\s+VERSION\s+USED BY/);
    expect(lines).toContain("Python 3.14");
    expect(runtime.pythonInventoryLines([])).toEqual([]);
  });

  it("records each series once in the setup ledger with its users, at its own path", () => {
    const { base, runtimeDir, venv } = build();
    const rows = runtime.pythonInventory({ base, runtimeDir, venv, probeVersion: () => "3.14.10" });
    expect(runtime.recordPythonInventory({ base, rows })).toBe(2);
    const inventory = JSON.parse(
      readFileSync(path.join(base, "runtime", "install-inventory.json"), "utf8"),
    ) as {
      entries: Record<string, { version: string; kind: string; usedBy?: string; home: string }>;
    };
    expect(inventory.entries["python:3.14"]?.version).toBe("3.14.10");
    expect(inventory.entries["python:3.14"]?.kind).toBe("python");
    expect(inventory.entries["python:3.13"]?.usedBy).toMatch(
      /training (voice|memory), training (voice|memory)/,
    );
    expect(inventory.entries["python:3.13"]?.home).toBe("friday-runtime");
  });

  it("reads the version out of a venv's pyvenv.cfg", () => {
    expect(runtime.pyvenvVersion("home = C:\\x\nversion = 3.15.0\n")).toBe("3.15.0");
    expect(runtime.pyvenvVersion("version_info = 3.14.2.final.0")).toBe("3.14.2");
    expect(runtime.pyvenvVersion("")).toBe("");
  });

  it("Doctor and the closing table of setup show the same inventory", () => {
    expect(read("scripts/check-environment.cjs")).toContain("runtime.pythonInventory()");
    expect(read("scripts/setup-notices.cjs")).toContain("pythonInventoryLines");
    expect(read("scripts/setup-python.cjs")).toContain("runtime.recordPythonInventory");
    expect(read("scripts/setup-training.cjs")).toContain("recordPythonInventory");
  });
});

describe("the training kit's other roads to a Python of its minor", () => {
  const kit = require_("../../scripts/setup-training.cjs") as {
    installPythonOtherRoads: (
      root: string,
      deps: Record<string, unknown>,
    ) => { path: string; via: string } | null;
    findPython: (
      root: string,
      deps: Record<string, unknown>,
    ) => { path: string; via: string } | null;
  };
  const rootDir = path.join(path.sep, "friday");
  const uvExe = path.join(
    rootDir,
    "runtime",
    "python-uv",
    "cpython-3.13.9-windows-x86_64-none",
    "python.exe",
  );

  it("does nothing off Windows, without the real-run flag, or without an exec", () => {
    const exec = () => ({ status: 0 });
    for (const deps of [
      { platform: "linux", otherPythonRoads: true, minor: "3.13", exec, uv: "uv" },
      { platform: "win32", minor: "3.13", exec, uv: "uv" },
      { platform: "win32", otherPythonRoads: true, minor: "3.13", uv: "uv" },
    ])
      expect(kit.installPythonOtherRoads(rootDir, deps)).toBeNull();
  });

  it("uv installs the minor into <root>/runtime/python-uv and that copy is used", () => {
    const calls: string[][] = [];
    let installed = false;
    const got = kit.installPythonOtherRoads(rootDir, {
      platform: "win32",
      otherPythonRoads: true,
      minor: "3.13",
      uv: "uv.exe",
      mkdir: () => undefined,
      readdir: () => (installed ? ["cpython-3.13.9-windows-x86_64-none"] : []),
      exists: (f: string) => installed && f === uvExe,
      log: () => undefined,
      exec: (_label: string, args: string[], opts: { env?: Record<string, string> }) => {
        calls.push(args);
        expect(opts.env?.["UV_PYTHON_INSTALL_DIR"]).toBe(
          path.join(rootDir, "runtime", "python-uv"),
        );
        installed = true;
        return { status: 0 };
      },
    });
    expect(calls[0]).toEqual(["uv.exe", "python", "install", "3.13", "--no-config"]);
    expect(got).toEqual({ path: uvExe, via: "uv python 3.13" });
  });

  it("winget is the next road when uv did not install it, and uv finds the registered copy", () => {
    const calls: string[] = [];
    const got = kit.installPythonOtherRoads(rootDir, {
      platform: "win32",
      otherPythonRoads: true,
      minor: "3.13",
      uv: "uv.exe",
      mkdir: () => undefined,
      readdir: () => [],
      exists: () => false,
      log: () => undefined,
      run: () => ({ status: 0, stdout: "C:\\Python313\\python.exe\n" }),
      exec: (label: string) => {
        calls.push(label);
        return label.startsWith("uv python") ? { status: 1 } : { status: 0 };
      },
    });
    expect(calls).toEqual(["uv python 3.13", "winget Python.Python.3.13"]);
    expect(got).toEqual({ path: "C:\\Python313\\python.exe", via: "winget Python.Python.3.13" });
  });

  it("findPython still answers null when no road gives an interpreter", () => {
    expect(
      kit.findPython(rootDir, {
        platform: "win32",
        minor: "3.13",
        exec: () => ({ status: 1 }),
        exists: () => false,
        env: {},
      }),
    ).toBeNull();
  });
});
