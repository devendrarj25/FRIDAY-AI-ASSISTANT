/**
 * Every test worker starts with the linker stand-ins first on its PATH (core/__tests__/helpers/dev-null-guard-setup.ts, the
 * vitest setupFiles entry), so no child a test spawns can make GNU ld delete the /dev/null device as root.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertDevNullIsDevice,
  installLinkerGuard,
  uninstallLinkerGuard,
} from "./helpers/dev-null-guard";

const onLinux = process.platform === "linux";

describe("worker PATH linker guard", () => {
  it("puts the stand-ins first on the inherited PATH on linux and leaves it alone elsewhere", () => {
    const first = (process.env["PATH"] ?? "").split(path.delimiter)[0] ?? "";
    if (onLinux) {
      expect(path.basename(first)).toMatch(/^friday-no-linker-/);
    } else {
      expect(path.basename(first)).not.toMatch(/^friday-no-linker-/);
    }
  });

  it("resolves ld, gcc, cc and ldconfig to the stand-ins in an inherited child", () => {
    if (!onLinux) return expect(process.platform).not.toBe("linux");
    for (const tool of ["ld", "gcc", "cc", "ldconfig"]) {
      const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" });
      expect(found.status, tool).toBe(0);
      expect(path.basename(path.dirname(found.stdout.trim())), tool).toMatch(/^friday-no-linker-/);
    }
  });

  it("the ctypes.util.find_library link probe leaves /dev/null a character device", () => {
    if (!onLinux) return expect(process.platform).not.toBe("linux");
    const probe = spawnSync("sh", ["-c", "ld -t -o /dev/null -lportaudio"], { encoding: "utf8" });
    expect(probe.status).toBe(1);
    expect(fs.statSync("/dev/null").isCharacterDevice()).toBe(true);
  });

  it("a child with stdio ignore still spawns afterwards", () => {
    const quiet = spawnSync(process.execPath, ["-e", "0"], { stdio: "ignore" });
    expect(quiet.error).toBeUndefined();
    expect(quiet.status).toBe(0);
  });
});

describe("assertDevNullIsDevice (the end-of-worker safety net)", () => {
  it("passes for a character device", () => {
    expect(() =>
      assertDevNullIsDevice(() => ({ isCharacterDevice: () => true }), "linux"),
    ).not.toThrow();
  });

  it("fails loudly, naming /dev/null and the linker, when it is a regular file", () => {
    expect(() =>
      assertDevNullIsDevice(() => ({ isCharacterDevice: () => false }), "linux"),
    ).toThrow(/\/dev\/null is not a character device.*\bld\b/s);
  });

  it("fails loudly when /dev/null was deleted", () => {
    const gone = () => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    };
    expect(() => assertDevNullIsDevice(gone, "linux")).toThrow(/\/dev\/null is missing.*\bld\b/s);
  });

  it("is a no-op on win32 and darwin", () => {
    const never = () => {
      throw new Error("must not stat");
    };
    expect(() => assertDevNullIsDevice(never, "win32")).not.toThrow();
    expect(() => assertDevNullIsDevice(never, "darwin")).not.toThrow();
  });
});

describe("installLinkerGuard and uninstallLinkerGuard on a scratch environment", () => {
  it("prepends once, removes the stand-in directory again and does nothing off linux", () => {
    const scratch: NodeJS.ProcessEnv = { PATH: ["/usr/bin", "/bin"].join(path.delimiter) };
    expect(installLinkerGuard(scratch, "win32")).toBe(false);
    expect(scratch["PATH"]).toBe(["/usr/bin", "/bin"].join(path.delimiter));
    try {
      expect(installLinkerGuard(scratch, "linux")).toBe(true);
      const guarded = (scratch["PATH"] ?? "").split(path.delimiter);
      expect(path.basename(guarded[0] ?? "")).toMatch(/^friday-no-linker-/);
      expect(guarded.slice(1)).toEqual(["/usr/bin", "/bin"]);
      expect(installLinkerGuard(scratch, "linux")).toBe(false);
      const dir = guarded[0] ?? "";
      // The stand-ins are shell scripts for the Linux linker: a Windows host gets the folder and no script.
      expect(fs.existsSync(path.join(dir, "ld"))).toBe(process.platform !== "win32");
      uninstallLinkerGuard(scratch, "linux");
      expect(scratch["PATH"]).toBe(["/usr/bin", "/bin"].join(path.delimiter));
      expect(fs.existsSync(dir)).toBe(false);
    } finally {
      installLinkerGuard();
    }
  });
});
