/**
 * A vendor installer that needs administrator rights, spawned plain, fails to start with Windows error 740 (Node reports
 * it as a spawn error). The job tries once more through the existing UAC wrapper (elevatedCommand). Nothing is spawned:
 * `launch` is injected.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));

describe("isElevationSpawnError", () => {
  it("knows the ways Node reports ERROR_ELEVATION_REQUIRED", () => {
    expect(toolchain.isElevationSpawnError({ errno: 740 })).toBe(true);
    expect(toolchain.isElevationSpawnError({ errno: -740 })).toBe(true);
    expect(toolchain.isElevationSpawnError({ code: "EACCES" })).toBe(true);
    expect(toolchain.isElevationSpawnError({ code: "UNKNOWN", message: "spawn UNKNOWN" })).toBe(
      true,
    );
    expect(
      toolchain.isElevationSpawnError({ message: "The requested operation requires elevation." }),
    ).toBe(true);
  });
  it("does not take a missing file or a plain failure for it", () => {
    expect(toolchain.isElevationSpawnError({ code: "ENOENT" })).toBe(false);
    expect(toolchain.isElevationSpawnError(null)).toBe(false);
    expect(toolchain.isElevationSpawnError(new Error("boom"))).toBe(false);
  });
});

describe("launchWithElevationRetry", () => {
  const command: [string, string[]] = ["C:\\dl\\tesseract-setup.exe", ["/S"]];
  const run = async (script: Array<{ code: number; fault: unknown }>, canElevate = true) => {
    const launched: Array<[string, string[]]> = [];
    const lines: string[] = [];
    const code = await toolchain.launchWithElevationRetry(command, {
      launch: async (cmd: [string, string[]]) => {
        launched.push(cmd);
        return script[launched.length - 1] ?? { code: -1, fault: { code: "EACCES" } };
      },
      canElevate: async () => canElevate,
      emit: (line: string) => lines.push(line),
    });
    return { code, launched, lines };
  };

  it("retries once through UAC when the spawn failed with 740 and returns the second code", async () => {
    const { code, launched, lines } = await run([
      { code: -1, fault: { errno: 740 } },
      { code: 0, fault: null },
    ]);
    expect(code).toBe(0);
    expect(launched).toHaveLength(2);
    expect(launched[0]).toEqual(command);
    expect(launched[1]![0]).toBe("powershell");
    expect(launched[1]![1].join(" ")).toContain("-Verb RunAs");
    expect(launched[1]![1].join(" ")).toContain("tesseract-setup.exe");
    expect(lines.join("\n")).toMatch(/administrator/i);
  });

  it("does not retry a normal failure, a success, or when FRIDAY already has administrator rights", async () => {
    expect((await run([{ code: 1603, fault: null }])).launched).toHaveLength(1);
    expect((await run([{ code: 0, fault: null }])).launched).toHaveLength(1);
    const elevated = await run([{ code: -1, fault: { errno: 740 } }], false);
    expect(elevated.launched).toHaveLength(1);
    expect(elevated.code).toBe(-1);
  });

  it("retries only once, even when the second spawn fails the same way", async () => {
    const { code, launched } = await run([
      { code: -1, fault: { errno: 740 } },
      { code: -1, fault: { errno: 740 } },
    ]);
    expect(launched).toHaveLength(2);
    expect(code).toBe(-1);
  });
});

describe("a declined administrator prompt", () => {
  const record = [
    "Start-Process : This command cannot be run due to the error: The operation was canceled by the user.",
    "At line:1 char:34",
    "+ ... e='Stop';$p=Start-Process -FilePath 'x.exe' -Verb RunAs -Wait ...",
    "+                 ~~~~~~~~~~~~~~~~~~~~~~~~",
    "    + CategoryInfo          : InvalidOperationException: (:) [Start-Process], InvalidOperationException",
    "    + FullyQualifiedErrorId : InvalidOperationException,Microsoft.PowerShell.Commands.StartProcessCommand",
  ];
  it("is told from PowerShell's wording and from Win32 error 1223", () => {
    expect(toolchain.isDeclinedElevation(record[0])).toBe(true);
    expect(toolchain.isDeclinedElevation("", 1223)).toBe(true);
    expect(toolchain.isDeclinedElevation("The installer failed", 1603)).toBe(false);
  });
  it("knows the lines of the PowerShell error record that follow the message", () => {
    for (const line of record.slice(1)) expect(toolchain.isPowerShellTraceLine(line)).toBe(true);
    expect(toolchain.isPowerShellTraceLine("installing Git")).toBe(false);
  });
  it("is one clear line that names the retry, and its own exit label", () => {
    const line = toolchain.declinedLine("Git");
    expect(line).toMatch(/administrator prompt was declined/);
    expect(line).toMatch(/Git stays at its installed version/);
    expect(line).toMatch(/npm run doctor/);
    expect(line).not.toMatch(/At line|CategoryInfo/);
    expect(toolchain.exitLabel({ declined: true, code: 1 })).toBe(
      "declined the administrator prompt",
    );
    expect(toolchain.exitLabel({ code: 1603 })).toBe("exit 1603");
  });
});

describe("the install job uses it", () => {
  it("wraps its spawn in launchWithElevationRetry and keeps the plain spawn line", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    expect(source).toContain("await launchWithElevationRetry(command, {");
    expect(source).toContain("child = spawnCommand(command[0], command[1])");
    expect(source).toContain("declinedLine(tool.name || id)");
    expect(source).toContain("exitLabel(last)");
  });
});
