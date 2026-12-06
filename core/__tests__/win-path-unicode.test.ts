/**
 * The registry PATH is read as Base64 of UTF-8 so a non-ASCII profile folder (a Hindi user name) survives PowerShell's
 * OEM-encoded pipe. Nothing runs: the PowerShell call is injected.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const winPath = require_(path.join(root, "scripts/win-path.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));

const hindi = "C:\\Users\\देवेंद्र\\AppData\\Local\\Programs\\Python\\Python313";
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("registry PATH read keeps non-ASCII folders", () => {
  it("asks PowerShell for Base64 of UTF-8 bytes", () => {
    expect(winPath.READ_PATH).toContain("ToBase64String");
    expect(winPath.READ_PATH).toContain("UTF8.GetBytes");
  });

  it("scripts/win-path.cjs round-trips a Hindi path", () => {
    const spawn = () => ({ status: 0, stdout: `${b64(`C:\\Windows;${hindi}`)}\r\n` });
    expect(winPath.readRegistryPath(spawn)).toBe(`C:\\Windows;${hindi}`);
    const env: Record<string, string> = { Path: "C:\\Windows" };
    winPath.refreshWindowsPath(env, () => winPath.readRegistryPath(spawn), "win32");
    expect(env["Path"]).toBe(`C:\\Windows;${hindi}`);
  });

  it("a failed or garbled read gives nothing", () => {
    expect(winPath.readRegistryPath(() => ({ status: 1, stdout: "" }))).toBe("");
    expect(winPath.decodePathOutput("C:\\Users\\D?vendra")).toBe("");
  });

  it("electron/toolchain.cjs round-trips a Hindi path through the injected exec", async () => {
    const saved = process.env["PATH"];
    process.env["PATH"] = "C:\\Windows";
    try {
      const exec = async () => `${b64(`C:\\Windows;${hindi}`)}\r\n`;
      expect(await toolchain.refreshPathFromRegistry(exec, true)).toBe(true);
      expect(process.env["PATH"]).toBe(`C:\\Windows;${hindi}`);
      expect(await toolchain.refreshPathFromRegistry(async () => "??", true)).toBe(false);
    } finally {
      process.env["PATH"] = saved;
    }
  });
});
