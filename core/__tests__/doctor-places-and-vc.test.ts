import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const probes = require_("../../scripts/doctor-probes.cjs");
const ledger = require_("../../scripts/setup-ledger.cjs");
const inventory = require_("../../electron/install-inventory.cjs");
const platform = require_("../../electron/plan-platform.cjs");
const read = (rel: string) => fs.readFileSync(path.join(__dirname, "../..", rel), "utf8");

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-places-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("Doctor names an item that sits outside its recorded home", () => {
  it("returns no row while every item is at its recorded place", () => {
    const inside = path.join(root, "models", "m.gguf");
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, "x");
    ledger.recordInventory(
      "model:m",
      { kind: "model", path: inside, home: "friday-models" },
      { root, pc: "" },
    );
    expect(probes.wrongPlaceRow({ root, pc: "" })).toBeNull();
  });

  it("names each wrong-place item with its recorded home and its actual path, in true wording", () => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-outside-"));
    const outside = path.join(outsideDir, "m.gguf");
    fs.writeFileSync(outside, "x");
    try {
      ledger.recordInventory(
        "model:o",
        { kind: "model", path: outside, home: "friday-models" },
        { root, pc: "" },
      );
      const row = probes.wrongPlaceRow({ root, pc: "" });
      expect(row.ok).toBe(false);
      expect(row.wrong).toHaveLength(1);
      expect(row.found).toContain("model:o");
      expect(row.found).toContain(outside);
      expect(row.found).toContain("friday-models");
      expect(row.found).toContain(path.join(root, "models"));
      expect(`${row.found} ${row.want}`).not.toMatch(/skipped|optional/i);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("is a warn-only row of the environment check", () => {
    const source = read("scripts/check-environment.cjs");
    const at = source.indexOf("probes.wrongPlaceRow");
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 700)).toMatch(/warn: true/);
  });
});

describe("plan destinations use the inventory's one home rule", () => {
  it("answers each toolkit row with the home install-inventory.homeOf gives, system or under the FRIDAY folder", () => {
    for (const home of ["machine", "friday-root"]) {
      const row = { id: "x", group: "toolkit", kind: "tool", home };
      const inv = inventory.homeOf({ home, path: null });
      const dest = platform.destinationOf(row);
      expect(dest.home).toBe(inv === "machine" || inv === "npm-global" ? "system" : "friday-root");
    }
    expect(
      platform.destinationOf({ id: "p", group: "toolkit", kind: "tool", manager: "pip" }),
    ).toMatchObject({
      home: "friday-root",
      rel: ["runtime", ".venv"],
    });
    expect(
      platform.destinationOf({ id: "n", group: "toolkit", kind: "tool", manager: "npm" }).home,
    ).toBe("system");
  });
});

describe("one reading of the Visual C++ runtime version", () => {
  const dllCall = (c: string[]) => c.includes("powershell");
  it("reads the registry Version value first, on the x64 key", () => {
    const calls: string[][] = [];
    const got = probes.vcRuntimeVersion(
      (cmd: string, args: string[]) => {
        calls.push([cmd, ...args]);
        return cmd === "reg" ? "    Version    REG_SZ    v14.44.35211.00\n" : "";
      },
      { arch: "x64", dll: "C:\\Windows\\System32\\vcruntime140.dll" },
    );
    expect(got).toEqual({ version: "14.44.35211.00", arch: "x64", source: "registry" });
    expect(calls.some(dllCall)).toBe(false);
  });

  it("tries arm64 first on an ARM PC and uses the file version only when the key has none", () => {
    const keys: string[] = [];
    const got = probes.vcRuntimeVersion(
      (cmd: string, args: string[]) => {
        if (cmd === "reg") {
          keys.push(args[1] as string);
          return "";
        }
        return "14.40.33810\n";
      },
      { arch: "arm64", dll: "C:\\x\\vcruntime140.dll" },
    );
    expect(keys[0]).toMatch(/Runtimes\\arm64$/);
    expect(keys[1]).toMatch(/Runtimes\\x64$/);
    expect(got).toEqual({ version: "14.40.33810", arch: "arm64", source: "file" });
    expect(probes.vcRuntimeVersion(() => "", { arch: "x64" })).toBeNull();
  });

  it("is the only reader: the environment check and the environment registry call it", () => {
    expect(read("scripts/check-environment.cjs")).toContain("probes.vcRuntimeVersion(");
    expect(read("scripts/env-registry.cjs")).toContain("probes.vcRuntimeVersion(");
    expect(read("scripts/check-environment.cjs")).not.toContain("vcRuntimeFromRegistry");
  });
});

describe("Doctor names a Python repair Setup could not finish", () => {
  it("prints nothing when nothing is pending, and one true line with the log path when something is", () => {
    expect(probes.setupPendingRow({ reason: "", root })).toBeNull();
    expect(probes.setupPendingRow({ reason: "   ", root })).toBeNull();
    const row = probes.setupPendingRow({ reason: "pip-timeout", root: "D:\\FRIDAY" });
    expect(row.ok).toBe(false);
    expect(row.found).toContain("pip-timeout");
    expect(row.found).toContain("D:\\FRIDAY\\logs\\setup.log");
  });

  it("reads PythonSetupPending from the registry on Windows only, and never throws", () => {
    const run = () => ({
      stdout:
        "\r\nHKEY_CURRENT_USER\\Software\\FRIDAY\r\n    PythonSetupPending    REG_SZ    runtime-helper-missing\r\n\r\n",
    });
    expect(probes.setupPendingValue({ run, platform: "win32" })).toBe("runtime-helper-missing");
    expect(probes.setupPendingValue({ run, platform: "linux" })).toBe("");
    expect(
      probes.setupPendingValue({
        run: () => {
          throw new Error("no reg");
        },
        platform: "win32",
      }),
    ).toBe("");
    expect(probes.setupPendingValue({ run: () => ({ stdout: "" }), platform: "win32" })).toBe("");
  });

  it("is a warn-only row of the environment check", () => {
    const source = read("scripts/check-environment.cjs");
    const at = source.indexOf("probes.setupPendingRow");
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 600)).toMatch(/warn: true/);
  });
});
