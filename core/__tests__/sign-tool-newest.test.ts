/**
 * The signing tool of the newest Windows SDK is chosen by a numeric version compare, never by text order.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const sign = require_(path.resolve(__dirname, "../../scripts/no-sign.cjs")) as {
  compareSdk: (a: string, b: string) => number;
  findSignTool: (env: Record<string, string>) => { path: string; version: string } | null;
};

describe("signtool of the newest SDK", () => {
  it("orders SDK folders as numbers: 10.0.22621.0 is newer than 10.0.9600.0", () => {
    expect(sign.compareSdk("10.0.22621.0", "10.0.9600.0")).toBeGreaterThan(0);
    expect(sign.compareSdk("10.0.9600.0", "10.0.22621.0")).toBeLessThan(0);
    expect(sign.compareSdk("10.0.22621.0", "10.0.22621.0")).toBe(0);
    expect(sign.compareSdk("x64", "10.0.1.0")).toBeLessThan(0);
  });

  it("picks the highest SDK across both Program Files folders", () => {
    const base = mkdtempSync(path.join(tmpdir(), "friday-sdk-"));
    const x86 = path.join(base, "x86");
    const x64 = path.join(base, "x64");
    for (const [root, version] of [
      [x86, "10.0.9600.0"],
      [x86, "10.0.22621.0"],
      [x64, "10.0.19041.0"],
    ] as const) {
      const dir = path.join(root, "Windows Kits", "10", "bin", version, "x64");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "signtool.exe"), "");
    }
    const found = sign.findSignTool({ "ProgramFiles(x86)": x86, ProgramFiles: x64 });
    expect(found?.version).toBe("10.0.22621.0");
    expect(
      sign.findSignTool({ "ProgramFiles(x86)": path.join(base, "none"), ProgramFiles: "" }),
    ).toBeNull();
  });

  it("sign-windows.ps1 sorts the SDK folders by [version], not by path text", () => {
    const text = readFileSync(path.resolve(__dirname, "../../scripts/sign-windows.ps1"), "utf8");
    expect(text).toContain("[version]::TryParse");
    expect(text).not.toContain("Sort-Object FullName");
  });
});
