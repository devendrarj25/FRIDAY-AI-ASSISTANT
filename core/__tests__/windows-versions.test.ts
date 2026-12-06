/**
 * Real versions for the rows that were detected by presence only (VC++ runtime, VS Build Tools, Windows Terminal,
 * Windows SDK). The parsers read recorded Windows output, the probes get an injected `run`, so no process starts here.
 * The text below has the shape the Windows tools print; a real PC is the unverified part (see FRIDAY_STATE.md).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const wv = require_("../../electron/windows-versions.cjs") as {
  PROBES: string[];
  readVersion: (
    name: string,
    deps: {
      run: (cmd: string, args: string[], t: number) => Promise<string | null>;
      env?: Record<string, string>;
    },
  ) => Promise<{ version: string | null; path?: string | null }>;
  parseVcRuntime: (t: string) => string | null;
  parseVswhere: (t: string) => { version: string; path: string | null } | null;
  parseAppxVersion: (t: string) => string | null;
  parseSdkRegistry: (t: string) => string | null;
  compareDotted: (a: string, b: string) => number;
};

describe("parsers", () => {
  it("the VC++ runtime: a file version or the registry value, always four numeric parts", () => {
    expect(wv.parseVcRuntime("14.44.35211.0\r\n")).toBe("14.44.35211.0");
    expect(
      wv.parseVcRuntime(
        "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\X64\r\n    Version    REG_SZ    v14.44.35211.00\r\n",
      ),
    ).toBe("14.44.35211.0");
    expect(wv.parseVcRuntime("")).toBeNull();
    expect(wv.parseVcRuntime("Cannot find path")).toBeNull();
  });

  it("vswhere: the newest complete instance, damaged or empty output is null", () => {
    const text = JSON.stringify([
      { installationVersion: "17.12.35506.116", installationPath: "C:\\VS\\old", isComplete: true },
      {
        installationVersion: "17.14.36012.4",
        installationPath: "C:\\VS\\new",
        displayName: "Build Tools",
        isComplete: true,
      },
      { installationVersion: "18.0.1.1", installationPath: "C:\\VS\\half", isComplete: false },
    ]);
    expect(wv.parseVswhere(text)).toEqual({
      version: "17.14.36012.4",
      path: "C:\\VS\\new",
      name: "Build Tools",
    });
    expect(wv.parseVswhere("[]")).toBeNull();
    expect(wv.parseVswhere("not json")).toBeNull();
    expect(wv.parseVswhere("")).toBeNull();
  });

  it("the Appx package version: the newest of several lines, noise ignored", () => {
    expect(wv.parseAppxVersion("1.22.11141.0\r\n1.23.2701.0\r\n")).toBe("1.23.2701.0");
    expect(wv.parseAppxVersion("Get-AppxPackage : not found\r\n")).toBeNull();
    expect(wv.parseAppxVersion("")).toBeNull();
  });

  it("the Windows SDK: the newest 10.0.N Installed Roots key, KitsRoot values are not versions, ProductVersion is the fallback", () => {
    const roots = [
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots",
      "    KitsRoot10    REG_SZ    C:\\Program Files (x86)\\Windows Kits\\10\\",
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots\\10.0.22621.0",
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots\\10.0.28000.0",
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots\\10.0.26100.0",
    ].join("\r\n");
    expect(wv.parseSdkRegistry(roots)).toBe("10.0.28000.0");
    expect(wv.parseSdkRegistry("    ProductVersion    REG_SZ    10.0.26100\r\n")).toBe(
      "10.0.26100",
    );
    expect(wv.parseSdkRegistry("    KitsRoot10    REG_SZ    C:\\Kits\r\n")).toBeNull();
  });

  it("compares dotted versions as numbers", () => {
    expect(wv.compareDotted("10.0.28000.1", "10.0.9.0")).toBe(1);
    expect(wv.compareDotted("1.2", "1.2.0.0")).toBe(0);
  });
});

describe("probes ask Windows through the injected runner and never guess", () => {
  const seen: string[] = [];
  const runner = (table: Record<string, string | null>) => async (cmd: string, args: string[]) => {
    seen.push(`${cmd} ${args.join(" ")}`);
    const hit = Object.keys(table).find((key) => `${cmd} ${args.join(" ")}`.includes(key));
    return hit ? (table[hit] ?? null) : null;
  };

  it("vc-runtime falls back to the registry when PowerShell says nothing", async () => {
    const run = runner({ "reg query": "    Version    REG_SZ    v14.50.1.00\r\n" });
    const got = await wv.readVersion("vc-runtime", { run, env: { SystemRoot: "C:\\Windows" } });
    expect(got.version).toBe("14.50.1.0");
    expect(got.path).toBe("C:\\Windows\\System32\\vcruntime140.dll");
  });

  it("vs-build-tools runs vswhere.exe from the installer folder and asks for the C++ tools component", async () => {
    seen.length = 0;
    const run = runner({
      "vswhere.exe": JSON.stringify([
        { installationVersion: "17.14.36012.4", installationPath: "C:\\BT" },
      ]),
    });
    const got = await wv.readVersion("vs-build-tools", {
      run,
      env: { "ProgramFiles(x86)": "C:\\PF86" },
    });
    expect(got).toEqual({ version: "17.14.36012.4", path: "C:\\BT" });
    expect(seen[0]).toContain("C:\\PF86\\Microsoft Visual Studio\\Installer\\vswhere.exe");
    expect(seen[0]).toContain("Microsoft.VisualStudio.Component.VC.Tools.x86.x64");
  });

  it("windows-terminal reads the MSIX package, windows-sdk the Windows Kits key", async () => {
    expect(
      (
        await wv.readVersion("windows-terminal", {
          run: runner({ Get_: null, "Get-AppxPackage": "1.23.2701.0\r\n" }),
        })
      ).version,
    ).toBe("1.23.2701.0");
    const sdk = runner({
      "Installed Roots":
        "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots\\10.0.26100.0\r\n",
    });
    expect((await wv.readVersion("windows-sdk", { run: sdk })).version).toBe("10.0.26100.0");
  });

  it("an unknown probe, a missing runner, a failing runner and silent output are all version null", async () => {
    const silent = async () => null;
    for (const name of wv.PROBES)
      expect((await wv.readVersion(name, { run: silent })).version).toBeNull();
    expect((await wv.readVersion("nope", { run: silent })).version).toBeNull();
    expect((await wv.readVersion("windows-sdk", {} as never)).version).toBeNull();
    const boom = async () => {
      throw new Error("spawn failed");
    };
    for (const name of wv.PROBES)
      expect((await wv.readVersion(name, { run: boom })).version).toBeNull();
  });
});

describe("the toolchain rows use them", () => {
  it("each presence-only row names its probe, and probeTool reads it", () => {
    const source = readFileSync(path.join(ROOT, "electron", "toolchain.cjs"), "utf8");
    for (const name of ["vs-build-tools", "windows-terminal", "windows-sdk", "vc-runtime"]) {
      expect(source).toContain(`versionProbe: "${name}"`);
      expect(wv.PROBES).toContain(name);
    }
    expect(source).toContain("await windowsVersionOf(tool)");
  });
});
