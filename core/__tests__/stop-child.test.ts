/**
 * On Windows `child.kill()` ends one process only, so a shell, npx, a Python launcher or an installer left what it
 * started running (a timed-out terminal command, a stopped MCP server, a cancelled fine-tune or model download, a pip
 * run). `stopChild` ends the whole tree there and signals the child elsewhere, and every site that used a bare kill uses it.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isTaskkill } from "./helpers/windows-host";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const { stopChild } = require_("../../electron/app-lifecycle.cjs") as {
  stopChild: (
    child: unknown,
    signal?: string,
    options?: {
      platform?: string;
      env?: Record<string, string>;
      spawn?: (...a: unknown[]) => unknown;
    },
  ) => boolean;
};

describe("stopChild", () => {
  it("ends the whole tree with taskkill /T /F on Windows", () => {
    const calls: unknown[][] = [];
    const spawn = (...a: unknown[]) => (calls.push(a), { unref() {} });
    const child = { pid: 4242, kill: () => expect.fail("kill() must not be used on Windows") };
    expect(stopChild(child, "SIGTERM", { platform: "win32", spawn })).toBe(true);
    expect(isTaskkill(calls[0]?.[0])).toBe(true);
    expect(calls[0]?.[1]).toEqual(["/pid", "4242", "/T", "/F"]);
  });

  it("names the absolute System32 programs when a SystemRoot is known, the bare names otherwise", () => {
    const life = require_("../../electron/app-lifecycle.cjs") as {
      taskkillExe: (env: Record<string, string>) => string;
      powershellExe: (env: Record<string, string>) => string;
    };
    expect(life.taskkillExe({ SystemRoot: "C:\\Windows" })).toBe(
      "C:\\Windows\\System32\\taskkill.exe",
    );
    expect(life.powershellExe({ SystemRoot: "C:\\Windows" })).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(life.taskkillExe({})).toBe("taskkill");
    expect(life.powershellExe({})).toBe("powershell.exe");
  });

  it("signals the child elsewhere, and never throws", () => {
    const sent: unknown[] = [];
    expect(
      stopChild({ pid: 1, kill: (s: string) => (sent.push(s), true) }, "SIGTERM", {
        platform: "linux",
      }),
    ).toBe(true);
    expect(sent).toEqual(["SIGTERM"]);
    expect(
      stopChild(
        {
          pid: 1,
          kill: () => {
            throw new Error("gone");
          },
        },
        "SIGKILL",
        { platform: "linux" },
      ),
    ).toBe(false);
    expect(stopChild(null)).toBe(false);
  });

  it("falls back to kill() for a child with no pid (a test double or a failed spawn)", () => {
    const sent: unknown[] = [];
    stopChild({ kill: (s?: string) => (sent.push(s ?? "default"), true) }, undefined, {
      platform: "win32",
    });
    expect(sent).toEqual(["default"]);
  });
});

describe("the places that start a program on the owner's behalf", () => {
  it.each([
    "terminal.cjs",
    "mcp-client.cjs",
    "finetune.cjs",
    "hf-hub-download.cjs",
    "kernel-deps.cjs",
    "whisper-cpp.cjs",
  ])("%s stops its child through stopChild, not a bare kill()", (file) => {
    const source = readFileSync(path.join(root, "electron", file), "utf8");
    expect(source).toContain("stopChild");
    const bare = source
      .split("\n")
      .filter((line) => /\bchild\.kill\(/.test(line) && !/^\s*(\*|\/\/)/.test(line));
    // terminal.cjs keeps its explicit POSIX SIGTERM then SIGKILL pair inside cancelRun.
    expect(bare.filter((line) => !/SIGTERM|SIGKILL/.test(line))).toEqual([]);
  });

  it("a module starts no program itself: it runs in the sandbox, which ends the whole tree on Windows", () => {
    const read = (file: string) => readFileSync(path.join(root, "electron", file), "utf8");
    for (const file of ["modules.cjs", "module-runner.cjs"]) {
      expect(read(file), file).not.toMatch(/child_process|\bspawn\(|\.kill\(/);
      expect(read(file), file).toContain("runPack");
    }
    const sandbox = read("sandbox.cjs").replace(/\s+/g, " ");
    const ends =
      sandbox.match(/if \(WIN\) killProcessTree\(child\.pid\); else child\.kill\(/g) ?? [];
    expect(ends.length).toBeGreaterThan(0);
    // No other place ends a sandboxed program, so none is left with its children alive.
    expect(sandbox.match(/child\.kill\(/g)).toHaveLength(ends.length);
  });
});
